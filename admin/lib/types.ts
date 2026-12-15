/**
 * Domain types for the admin panel.
 *
 * `Article` is the normalised shape the UI consumes. It is mapped from the raw
 * Shopify Admin REST article JSON in `lib/shopify.ts` (`published_at` -> `visible`,
 * comma-joined `tags` string -> `string[]`, numeric `id` -> `string`).
 */
export interface Article {
  /** Shopify article id, stringified for stable use in URLs/keys. */
  id: string;
  title: string;
  bodyHtml: string;
  summaryHtml: string;
  handle: string;
  author: string;
  /** Split from Shopify's comma-joined tags string; trimmed, empties dropped. */
  tags: string[];
  /** Derived: Shopify `published_at != null` means the article is live/visible. */
  visible: boolean;
  /** ISO timestamp string, or null when the article is a hidden/unpublished draft. */
  publishedAt: string | null;
  /**
   * ISO timestamp of creation. Distinct from `updatedAt` on purpose: editing an
   * old post moves `updatedAt`, so only this one answers "when was this
   * produced", which is what the blog automation health check reads.
   */
  createdAt: string;
  /** ISO timestamp string of the last update. */
  updatedAt: string;
  /** SEO title tag (Shopify metafield global.title_tag), "" when unset/unloaded. */
  metaTitle: string;
  /** SEO meta description (Shopify metafield global.description_tag), "" when unset/unloaded. */
  metaDescription: string;
}

/**
 * Input payload for creating or updating an article. This is the editor-facing
 * shape; `lib/shopify.ts` converts it to Shopify's write payload
 * (tags array -> comma string, `visible` -> `published`, meta fields -> metafields).
 */
export interface ArticleInput {
  title: string;
  bodyHtml: string;
  summaryHtml: string;
  author: string;
  tags: string[];
  visible: boolean;
  /**
   * SEO title tag (Shopify metafield global.title_tag). On update, omitting it
   * leaves the stored value alone and "" removes it.
   */
  metaTitle?: string;
  /** SEO meta description (global.description_tag). Same rules as `metaTitle`. */
  metaDescription?: string;
}

/**
 * A single product image. Mapped from Shopify's raw product image JSON in
 * `lib/shopify.ts` (numeric `id` -> `string`, `alt` defaulted to null).
 */
export interface ProductImage {
  /** Shopify image id, stringified for stable use in URLs/keys. */
  id: string;
  src: string;
  alt: string | null;
  /** 1-based ordering position within the product's image list. */
  position: number;
}

/**
 * The normalised product shape the UI consumes. Mapped from the raw Shopify
 * Admin REST product JSON in `lib/shopify.ts` (`body_html` -> `bodyHtml`,
 * `image` -> `featuredImage`, numeric `id` -> `string`).
 */
export interface Product {
  /** Shopify product id, stringified for stable use in URLs/keys. */
  id: string;
  title: string;
  handle: string;
  status: string;
  bodyHtml: string;
  /** Shopify `product_type` (custom category label), "" when unset. */
  productType: string;
  /** Split from Shopify's comma-joined tags string; trimmed, empties dropped. */
  tags: string[];
  /** The first variant's price as a decimal string (e.g. "12.99"), "" when none. */
  price: string;
  /** The first variant's id, stringified — required to write price updates. */
  variantId: string;
  /** SEO title tag (Shopify metafield global.title_tag), "" when unset/unloaded. */
  metaTitle: string;
  /** SEO meta description (Shopify metafield global.description_tag), "" when unset/unloaded. */
  metaDescription: string;
  /** The product's featured image src, or null when it has no images. */
  featuredImage: string | null;
  images: ProductImage[];
}

/**
 * Input payload for updating a product. Every field is optional so callers can
 * patch fields independently; `lib/shopify.ts` only writes the fields that are
 * present (`bodyHtml` -> Shopify `body_html`, `tags` -> comma string, `price`
 * -> first variant price, `metaTitle`/`metaDescription` -> global metafields).
 */
export interface ProductUpdateInput {
  title?: string;
  bodyHtml?: string;
  productType?: string;
  tags?: string[];
  status?: string;
  price?: string;
  metaTitle?: string;
  metaDescription?: string;
}

/**
 * Input payload for creating a product. Only `title` is required; every other
 * field is optional. `lib/shopify.ts` converts it to Shopify's create payload
 * (tags array -> comma string, `price` -> first variant, meta fields ->
 * global metafields; `status` defaults to "draft" when omitted).
 */
export interface ProductCreateInput {
  title: string;
  bodyHtml?: string;
  productType?: string;
  tags?: string[];
  status?: string;
  price?: string;
  metaTitle?: string;
  metaDescription?: string;
}

/**
 * A product variant reduced to the fields the store checks read.
 *
 * Kept separate from `Product` on purpose. `Product` is the editor-facing
 * shape and the forms write it back; these fields are read-only here and
 * adding them to `Product` would invite a form to start writing weights and
 * barcodes it has no UI for.
 */
export interface AuditVariant {
  id: string;
  sku: string;
  /** Manufacturer barcode (EAN/GTIN). Empty string when unset. */
  barcode: string;
  /** Shipping weight in grams. Shopify reports 0 for a blank field, so 0 and
   * "unset" are indistinguishable and both land here as null. */
  grams: number | null;
  requiresShipping: boolean;
  /**
   * Units Shopify believes are on hand, or null when this variant's inventory
   * is not tracked. Null and 0 mean opposite things: untracked sells freely,
   * zero refuses the sale, so they must not collapse into one number.
   */
  inventoryQuantity: number | null;
}

/** A product plus the variant detail the checks need. */
export interface AuditProduct {
  id: string;
  title: string;
  handle: string;
  status: string;
  /** The SEO title (`seo.title`), "" when Shopify falls back to the product title. */
  metaTitle: string;
  metaDescription: string;
  variants: AuditVariant[];
}

/** How a discount code limits its own use. Read-only; the checks only report. */
export interface DiscountCode {
  id: string;
  title: string;
  /** Shopify status: ACTIVE, EXPIRED or SCHEDULED. */
  status: string;
  /** ISO timestamp the code stops working, or null when it never expires. */
  endsAt: string | null;
  /** Total redemptions allowed across all customers, null when unlimited. */
  usageLimit: number | null;
  appliesOncePerCustomer: boolean;
  /** Times the code has been used. */
  usageCount: number;
  /** Percentage off as a fraction (0.3 = 30%), null for fixed-amount codes. */
  percentage: number | null;
  /** Fixed amount off, null for percentage codes. */
  fixedAmount: number | null;
  /** Minimum basket subtotal required, null when there is no minimum. */
  minimumSubtotal: number | null;
}
