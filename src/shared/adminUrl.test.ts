import { describe, expect, it } from 'vitest'
import { variantAdminUrl } from './adminUrl'
import type { SnapshotVariant } from './types'

const v: SnapshotVariant = {
  variantId: 'gid://shopify/ProductVariant/456',
  productId: 'gid://shopify/Product/123',
  sku: 'TOTE-NAT-L',
  barcode: null,
  productTitle: 'Canvas tote',
  variantTitle: 'Natural / Large',
  imageUrl: null,
  onHand: 1
}

describe('variantAdminUrl', () => {
  it('links straight to the variant', () => {
    expect(variantAdminUrl('my-store.myshopify.com', v)).toBe(
      'https://admin.shopify.com/store/my-store/products/123/variants/456'
    )
  })
  it('falls back to a SKU search when the product ID is unknown', () => {
    expect(variantAdminUrl('my-store.myshopify.com', { ...v, productId: undefined })).toBe(
      'https://admin.shopify.com/store/my-store/products?query=TOTE-NAT-L'
    )
  })
})
