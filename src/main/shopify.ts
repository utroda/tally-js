import type { DownloadPhase, ShopifyTestResult, SnapshotVariant } from '@shared/types'

/** Pinned Admin API version (docs/PLAN.md → Shopify integration). */
export const API_VERSION = '2026-10'
export const REQUIRED_SCOPES = ['read_products', 'read_inventory', 'read_locations']

export interface ShopifyConfig {
  domain: string
  clientId: string
  clientSecret: string
}

/**
 * Accepts "my-store", "my-store.myshopify.com" or a pasted admin URL and
 * returns "my-store.myshopify.com". Anything else is rejected, so the client
 * secret is only ever sent to a *.myshopify.com host.
 */
export function normalizeDomain(input: string): string {
  let s = input.trim().toLowerCase()
  s = s.replace(/^https?:\/\//, '').split(/[/?#]/)[0]
  if (!s.includes('.')) s = `${s}.myshopify.com`
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(s)) {
    throw new Error('Store domain must look like your-store.myshopify.com')
  }
  return s
}

export class ShopifyError extends Error {}

/** Shopify rejected a bulk export request itself (as opposed to a network problem or cancel). */
class BulkUnavailableError extends ShopifyError {}

export type ProgressFn = (done: number, total: number, phase: DownloadPhase) => void

const LOCATION_GID = /^gid:\/\/shopify\/Location\/\d+$/

/**
 * Turn a failed token response into a message that says what Shopify actually
 * reported. Shopify's OAuth errors look like {"error": "...", "error_description": "..."}.
 * The response never contains our secret, so it is safe to show.
 */
export function describeTokenError(status: number, body: string, domain: string): string {
  let code = ''
  let description = ''
  try {
    const j = JSON.parse(body) as { error?: unknown; error_description?: unknown; errors?: unknown }
    code = typeof j.error === 'string' ? j.error : ''
    description =
      typeof j.error_description === 'string' ? j.error_description : typeof j.errors === 'string' ? j.errors : ''
  } catch {
    // Not JSON (e.g. an HTML error page).
  }
  const detail = [code, description].filter(Boolean).join(': ') || `HTTP ${status}`
  const shopify = ` (Shopify said: ${detail})`

  if (code === 'shop_not_permitted') {
    return `Shopify won't issue a token for ${domain} with these keys. The app must belong to the same Shopify organization as the store and be installed on it.${shopify}`
  }
  if (code === 'invalid_client') {
    return `Shopify didn't accept the client ID and secret. Check they're the Client ID and Client secret from the app's Settings in the Dev Dashboard (not an Admin API access token), with no extra characters.${shopify}`
  }
  if (code === 'unauthorized_client' || /not installed|app_not_installed/i.test(body)) {
    return `The app isn't allowed to sign in to ${domain} yet. Install it on the store from the Dev Dashboard (and release a version if you haven't), then try again.${shopify}`
  }
  if (code === 'unsupported_grant_type') {
    return `Shopify doesn't allow this sign-in method for this app. Only apps created in the Dev Dashboard, in the store's own organization, can use it.${shopify}`
  }
  if (status === 404) return `No Shopify store found at ${domain}. Use the store's .myshopify.com address.${shopify}`
  return `Shopify sign-in failed${shopify}`
}

class MaxCostError extends ShopifyError {}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      reject(signal.reason)
    })
  })

interface Token {
  value: string
  expiresAt: number
  key: string
  scopes: string[]
}

interface GraphQLResponse<T> {
  data?: T
  errors?: { message: string; extensions?: { code?: string } }[]
  extensions?: {
    cost?: {
      requestedQueryCost: number
      throttleStatus?: { currentlyAvailable: number; restoreRate: number; maximumAvailable: number }
    }
  }
}

/**
 * Read-only Shopify Admin API client. Runs only in the main process.
 * Auth is the client credentials grant: tokens last 24 h, so one is fetched on
 * first use, refreshed a minute before expiry, and re-fetched after any 401.
 */
export class ShopifyClient {
  private token: Token | null = null
  /** Cost points left in Shopify's leaky bucket, from the last response. */
  private bucket: { available: number; restoreRate: number } | null = null

  /**
   * @param baseUrl Dev/test only: send requests somewhere other than
   *   https://{domain} (a local mock). Never set in packaged builds.
   */
  constructor(
    private config: () => Promise<ShopifyConfig | null>,
    private baseUrl?: string
  ) {}

  private origin(domain: string): string {
    return this.baseUrl ?? `https://${domain}`
  }

  invalidate(): void {
    this.token = null
  }

  private async requireConfig(): Promise<ShopifyConfig> {
    const c = await this.config()
    if (!c) throw new ShopifyError('Shopify is not set up yet. Add your store and app keys in Settings.')
    return c
  }

  private async getToken(signal?: AbortSignal): Promise<Token> {
    const c = await this.requireConfig()
    const key = `${c.domain}|${c.clientId}`
    if (this.token && this.token.key === key && Date.now() < this.token.expiresAt - 60_000) {
      return this.token
    }

    let res: Response
    try {
      res = await fetch(`${this.origin(c.domain)}/admin/oauth/access_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: c.clientId,
          client_secret: c.clientSecret
        }),
        signal
      })
    } catch (err) {
      if (signal?.aborted) throw err
      throw new ShopifyError(`Couldn't reach ${c.domain}. Check the store domain and your internet connection.`)
    }

    const text = await res.text()
    if (!res.ok) {
      const message = describeTokenError(res.status, text, c.domain)
      console.error(`Shopify token request failed: HTTP ${res.status} ${text.slice(0, 500)}`)
      throw new ShopifyError(message)
    }

    let body: { access_token?: string; scope?: string; expires_in?: number }
    try {
      body = JSON.parse(text)
    } catch {
      throw new ShopifyError('Shopify sent an unexpected sign-in response.')
    }
    if (!body.access_token) throw new ShopifyError('Shopify sign-in returned no access token.')

    this.token = {
      value: body.access_token,
      expiresAt: Date.now() + (body.expires_in ?? 86_399) * 1000,
      key,
      scopes: (body.scope ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    }
    return this.token
  }

  async graphql<T>(query: string, variables: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    const c = await this.requireConfig()
    for (let attempt = 0; ; attempt++) {
      const token = await this.getToken(signal)
      let res: Response
      try {
        res = await fetch(`${this.origin(c.domain)}/admin/api/${API_VERSION}/graphql.json`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Shopify-Access-Token': token.value
          },
          body: JSON.stringify({ query, variables }),
          signal
        })
      } catch (err) {
        if (signal?.aborted) throw err
        if (attempt < 3) {
          await sleep(1000 * (attempt + 1), signal)
          continue
        }
        throw new ShopifyError('Lost the connection to Shopify.')
      }

      if (res.status === 401 && attempt === 0) {
        this.invalidate()
        continue
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 5) {
        await sleep(1000 * (attempt + 1), signal)
        continue
      }
      if (!res.ok) throw new ShopifyError(`Shopify API error (HTTP ${res.status}).`)

      const json = (await res.json()) as GraphQLResponse<T>
      const status = json.extensions?.cost?.throttleStatus
      if (status) this.bucket = { available: status.currentlyAvailable, restoreRate: status.restoreRate }

      if (json.errors?.length) {
        const codes = json.errors.map((e) => e.extensions?.code)
        if (codes.includes('THROTTLED') && attempt < 8) {
          await sleep(1000, signal)
          continue
        }
        if (codes.includes('MAX_COST_EXCEEDED')) throw new MaxCostError(json.errors[0].message)
        if (codes.includes('ACCESS_DENIED')) {
          throw new ShopifyError(
            `Shopify denied access: ${json.errors[0].message} The app needs ${REQUIRED_SCOPES.join(', ')}.`
          )
        }
        throw new ShopifyError(`Shopify: ${json.errors.map((e) => e.message).join('; ')}`)
      }
      if (!json.data) throw new ShopifyError('Shopify returned no data.')
      return json.data
    }
  }

  /** Wait until the throttle bucket can afford a query of roughly `cost` points. */
  private async pace(cost: number, signal?: AbortSignal): Promise<void> {
    if (!this.bucket || this.bucket.available >= cost) return
    const wait = ((cost - this.bucket.available) / Math.max(this.bucket.restoreRate, 1)) * 1000
    await sleep(Math.min(wait, 10_000), signal)
  }

  async test(): Promise<ShopifyTestResult> {
    const token = await this.getToken()
    const missing = REQUIRED_SCOPES.filter((s) => !token.scopes.includes(s))
    // Shopify can grant write_* in place of read_*; accept either.
    const reallyMissing = missing.filter((s) => !token.scopes.includes(s.replace('read_', 'write_')))
    if (token.scopes.length && reallyMissing.length) {
      throw new ShopifyError(
        `The app is missing scopes: ${reallyMissing.join(', ')}. Add them in the Dev Dashboard, release a new version and reinstall it on the store.`
      )
    }

    const data = await this.graphql<{
      shop: { name: string; myshopifyDomain: string }
      locations: { nodes: { id: string; name: string }[] }
      productVariantsCount: { count: number } | null
    }>(`query TallyTest {
      shop { name myshopifyDomain }
      locations(first: 50) { nodes { id name } }
      productVariantsCount(limit: null) { count }
    }`)
    return {
      shopName: data.shop.name,
      domain: data.shop.myshopifyDomain,
      locations: data.locations.nodes,
      variantCount: data.productVariantsCount?.count ?? 0
    }
  }

  /**
   * Download every variant (SKU, barcode, titles, ~160 px image, on-hand at
   * `locationId`). Uses a bulk export: one request, no paging or rate limits,
   * and no 25,000-item pagination cap. If Shopify rejects the bulk request
   * itself, falls back to paging.
   */
  async downloadSnapshot(
    locationId: string,
    onProgress: ProgressFn,
    signal: AbortSignal
  ): Promise<{ variants: SnapshotVariant[]; currency: string | null }> {
    if (!LOCATION_GID.test(locationId)) throw new ShopifyError('Saved Shopify location ID looks wrong. Choose it again in Settings.')
    const { total, currency } = await this.catalogInfo(signal)
    try {
      return { variants: await this.downloadBulk(locationId, total, onProgress, signal), currency }
    } catch (err) {
      if (!(err instanceof BulkUnavailableError) || signal.aborted) throw err
      console.warn(`Bulk export unavailable, falling back to paging: ${err.message}`)
      return { variants: await this.downloadPaged(locationId, total, onProgress, signal), currency }
    }
  }

  private async catalogInfo(signal: AbortSignal): Promise<{ total: number; currency: string | null }> {
    const data = await this.graphql<{ shop: { currencyCode: string } | null; productVariantsCount: { count: number } | null }>(
      `query TallyCount { shop { currencyCode } productVariantsCount(limit: null) { count } }`,
      {},
      signal
    )
    return { total: data.productVariantsCount?.count ?? 0, currency: data.shop?.currencyCode ?? null }
  }

  private async downloadBulk(
    locationId: string,
    total: number,
    onProgress: ProgressFn,
    signal: AbortSignal
  ): Promise<SnapshotVariant[]> {
    onProgress(0, total, 'exporting')
    // The bulk query is a plain string (no variables inside it), so the
    // location ID is inlined; it was validated against LOCATION_GID above.
    const inner = `{ productVariants { edges { node {${VARIANT_FIELDS.replace('$locationId', JSON.stringify(locationId))} } } } }`

    let start: BulkRunResponse
    try {
      start = await this.graphql<BulkRunResponse>(BULK_RUN_MUTATION, { query: inner, groupObjects: false }, signal)
    } catch (err) {
      // GraphQL-level rejection of the bulk mutation (not network/abort).
      if (err instanceof ShopifyError && !signal.aborted && err.message.startsWith('Shopify: ')) {
        throw new BulkUnavailableError(err.message)
      }
      throw err
    }
    const op = start.bulkOperationRunQuery
    if (op.userErrors.length || !op.bulkOperation) {
      throw new BulkUnavailableError(op.userErrors.map((e) => e.message).join('; ') || 'Bulk export was not started.')
    }
    const id = op.bulkOperation.id

    // Stop the export on Shopify's side if the user cancels.
    const cancel = () => {
      void this.graphql(BULK_CANCEL_MUTATION, { id }).catch(() => undefined)
    }
    signal.addEventListener('abort', cancel, { once: true })

    try {
      const started = Date.now()
      for (;;) {
        // Small catalogs finish in seconds; back off for long exports.
        await sleep(Date.now() - started < 30_000 ? 1500 : 5000, signal)
        const { bulkOperation: b } = await this.graphql<BulkStatusResponse>(BULK_STATUS_QUERY, { id }, signal)
        if (!b) throw new ShopifyError('Shopify lost track of the bulk export.')
        const done = Number(b.rootObjectCount ?? 0)
        onProgress(Math.min(done, total || done), Math.max(total, done), 'exporting')

        if (b.status === 'COMPLETED') {
          if (!b.url) return [] // No variants at all.
          onProgress(Math.max(total, done), Math.max(total, done), 'fetching')
          return this.readBulkFile(b.url, signal)
        }
        if (b.status === 'FAILED' || b.status === 'CANCELED' || b.status === 'EXPIRED') {
          if (b.errorCode === 'ACCESS_DENIED') {
            throw new ShopifyError(`Shopify denied the export. The app needs ${REQUIRED_SCOPES.join(', ')}.`)
          }
          throw new ShopifyError(
            `Shopify's export ${b.status.toLowerCase()}${b.errorCode ? ` (${b.errorCode})` : ''}. Try again.`
          )
        }
      }
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  /** The export is JSONL: one variant per line (no nested connections, so no __parentId lines). */
  private async readBulkFile(url: string, signal: AbortSignal): Promise<SnapshotVariant[]> {
    // Signed URL from Shopify; no access token is sent with it.
    let res: Response
    try {
      res = await fetch(url, { signal })
    } catch (err) {
      if (signal.aborted) throw err
      throw new ShopifyError("Couldn't download Shopify's export file.")
    }
    if (!res.ok) throw new ShopifyError(`Couldn't download Shopify's export file (HTTP ${res.status}).`)
    const text = await res.text()
    const variants: SnapshotVariant[] = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      const node = JSON.parse(line) as VariantNode & { __parentId?: string }
      if (node.__parentId || !node.id?.includes('/ProductVariant/')) continue
      variants.push(toSnapshotVariant(node))
    }
    return variants
  }

  /**
   * Fallback: page through variants. Page size starts at 100 (a 250 page with
   * this nesting can exceed Shopify's 1,000-point query cap) and halves on
   * MAX_COST_EXCEEDED.
   */
  private async downloadPaged(
    locationId: string,
    knownTotal: number,
    onProgress: ProgressFn,
    signal: AbortSignal
  ): Promise<SnapshotVariant[]> {
    let total = knownTotal
    onProgress(0, total, 'paging')

    const variants: SnapshotVariant[] = []
    let after: string | null = null
    let pageSize = 100
    let lastCost = 0

    for (;;) {
      await this.pace(lastCost, signal)
      let page: VariantPage
      try {
        page = await this.graphql<VariantPage>(VARIANTS_QUERY, { first: pageSize, after, locationId }, signal)
      } catch (err) {
        if (err instanceof MaxCostError && pageSize > 10) {
          pageSize = Math.floor(pageSize / 2)
          continue
        }
        throw err
      }
      lastCost = pageSize * 10

      for (const n of page.productVariants.nodes) variants.push(toSnapshotVariant(n))
      if (variants.length > total) total = variants.length
      onProgress(variants.length, total, 'paging')

      if (!page.productVariants.pageInfo.hasNextPage) break
      after = page.productVariants.pageInfo.endCursor
    }
    onProgress(variants.length, variants.length, 'paging')
    return variants
  }

  /** Re-read one variant (e.g. after fixing its on-hand in Shopify admin). */
  async fetchVariant(variantId: string, locationId: string): Promise<SnapshotVariant> {
    const data = await this.graphql<{ productVariant: VariantNode | null }>(VARIANT_QUERY, { id: variantId, locationId })
    if (!data.productVariant) throw new ShopifyError('This variant no longer exists in Shopify.')
    return { ...toSnapshotVariant(data.productVariant), syncedAt: new Date().toISOString() }
  }
}

function toSnapshotVariant(n: VariantNode): SnapshotVariant {
  const qty = n.inventoryItem?.inventoryLevel?.quantities?.find((q) => q.name === 'on_hand')
  return {
    variantId: n.id,
    productId: n.product.id,
    sku: n.sku || null,
    barcode: n.barcode || null,
    productTitle: n.product.title,
    variantTitle: n.title,
    imageUrl: n.product.featuredMedia?.preview?.image?.url ?? null,
    onHand: qty?.quantity ?? 0,
    unitCost: money(n.inventoryItem?.unitCost?.amount),
    price: money(n.price)
  }
}

function money(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

interface VariantNode {
  id: string
  sku: string | null
  barcode: string | null
  title: string
  price: string | null
  product: { id: string; title: string; featuredMedia: { preview: { image: { url: string } | null } | null } | null }
  inventoryItem: {
    unitCost: { amount: string } | null
    inventoryLevel: { quantities: { name: string; quantity: number }[] } | null
  } | null
}

interface VariantPage {
  productVariants: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null }
    nodes: VariantNode[]
  }
}

/** Fields Tally reads for each variant; shared by the full download and single-row sync. */
const VARIANT_FIELDS = `
  id
  sku
  barcode
  title
  price
  product {
    id
    title
    featuredMedia { preview { image { url(transform: { maxWidth: 160 }) } } }
  }
  inventoryItem {
    unitCost { amount }
    inventoryLevel(locationId: $locationId) {
      quantities(names: ["on_hand"]) { name quantity }
    }
  }`

interface BulkRunResponse {
  bulkOperationRunQuery: {
    bulkOperation: { id: string; status: string } | null
    userErrors: { field: string[] | null; message: string }[]
  }
}

interface BulkStatusResponse {
  bulkOperation: {
    id: string
    status: 'CREATED' | 'RUNNING' | 'COMPLETED' | 'CANCELING' | 'CANCELED' | 'FAILED' | 'EXPIRED'
    errorCode: string | null
    rootObjectCount: string | number | null
    url: string | null
  } | null
}

const BULK_RUN_MUTATION = `mutation TallyBulkRun($query: String!, $groupObjects: Boolean!) {
  bulkOperationRunQuery(query: $query, groupObjects: $groupObjects) {
    bulkOperation { id status }
    userErrors { field message }
  }
}`

const BULK_STATUS_QUERY = `query TallyBulkStatus($id: ID!) {
  bulkOperation(id: $id) { id status errorCode rootObjectCount url }
}`

const BULK_CANCEL_MUTATION = `mutation TallyBulkCancel($id: ID!) {
  bulkOperationCancel(id: $id) { bulkOperation { id status } userErrors { field message } }
}`

const VARIANTS_QUERY = `query TallyVariants($first: Int!, $after: String, $locationId: ID!) {
  productVariants(first: $first, after: $after, sortKey: ID) {
    pageInfo { hasNextPage endCursor }
    nodes {${VARIANT_FIELDS}
    }
  }
}`

const VARIANT_QUERY = `query TallyVariant($id: ID!, $locationId: ID!) {
  productVariant(id: $id) {${VARIANT_FIELDS}
  }
}`
