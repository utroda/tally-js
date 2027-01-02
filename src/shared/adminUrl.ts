import type { SnapshotVariant } from './types'

/** "gid://shopify/ProductVariant/123" → "123" */
function numericId(gid: string): string | null {
  return gid.match(/\/(\d+)$/)?.[1] ?? null
}

/**
 * Shopify admin page for a variant, where its on-hand can be fixed.
 * Snapshots from before product IDs were stored fall back to a product search
 * by SKU (or title).
 */
export function variantAdminUrl(storeDomain: string, v: SnapshotVariant): string {
  const handle = storeDomain.replace(/\.myshopify\.com$/, '')
  const base = `https://admin.shopify.com/store/${encodeURIComponent(handle)}`
  const productId = v.productId ? numericId(v.productId) : null
  const variantId = numericId(v.variantId)
  if (productId && variantId) return `${base}/products/${productId}/variants/${variantId}`
  return `${base}/products?query=${encodeURIComponent(v.sku ?? v.productTitle)}`
}
