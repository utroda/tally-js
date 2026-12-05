import { describe, expect, it } from 'vitest'
import { describeTokenError, normalizeDomain } from './shopify'

describe('normalizeDomain', () => {
  it('accepts handles, domains and admin URLs', () => {
    expect(normalizeDomain('my-store')).toBe('my-store.myshopify.com')
    expect(normalizeDomain(' My-Store.myshopify.com ')).toBe('my-store.myshopify.com')
    expect(normalizeDomain('https://my-store.myshopify.com/admin/products')).toBe('my-store.myshopify.com')
  })
  it('rejects non-myshopify hosts so the secret only goes to Shopify', () => {
    expect(() => normalizeDomain('mystore.com')).toThrow()
    expect(() => normalizeDomain('evil.example/my-store.myshopify.com')).toThrow()
  })
})

describe('describeTokenError', () => {
  const d = (status: number, body: string) => describeTokenError(status, body, 's.myshopify.com')
  it("includes Shopify's own error code and description", () => {
    const m = d(400, '{"error":"invalid_client","error_description":"Client authentication failed"}')
    expect(m).toContain('Client ID and Client secret')
    expect(m).toContain('Shopify said: invalid_client: Client authentication failed')
  })
  it('explains shop_not_permitted', () => {
    expect(d(400, '{"error":"shop_not_permitted"}')).toContain('same Shopify organization')
  })
  it('falls back to the HTTP status for non-JSON bodies', () => {
    expect(d(400, '<html>oops</html>')).toBe('Shopify sign-in failed (Shopify said: HTTP 400)')
  })
  it('passes through unknown codes instead of guessing', () => {
    expect(d(400, '{"error":"invalid_request","error_description":"Missing grant"}')).toContain('invalid_request: Missing grant')
  })
})
