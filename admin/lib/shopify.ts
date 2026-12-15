/**
 * Shopify Admin REST client for blog articles.
 *
 * Verified against the store's `blog-engine/src/shopify-adapter.ts`:
 *   - REST, API version 2024-10
 *   - Auth header "X-Shopify-Access-Token"
 *   - Resolve blog id by handle, then operate on /blogs/{id}/articles.json
 *
 * Auth: the access token is resolved at runtime via `getAccessToken()`, which
 * supports two credential modes:
 *   1. A static SHOPIFY_ADMIN_TOKEN (legacy) — used verbatim when present.
 *   2. SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET — exchanged for a short-lived
 *      token via the OAuth `client_credentials` grant, then cached in-module
 *      until ~2 minutes before it expires.
 *
 * Fallback: when NONE of those credentials are configured the network is never
 * touched — realistic INature mock data is returned instead so the whole UI is
 * navigable before credentials exist.
 */
import type {
  Article,
  ArticleInput,
  AuditProduct,
  DiscountCode,
  Product,
  ProductCreateInput,
  ProductImage,
  ProductUpdateInput,
} from "@/lib/types";

const API_VERSION = "2024-10";
const DEFAULT_BLOG_HANDLE = "news";

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

export interface ShopifyEnv {
  readonly shop: string;
  readonly token: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly blogHandle: string;
}

export function readEnv(): ShopifyEnv {
  return {
    shop: (process.env.SHOPIFY_SHOP ?? "").trim(),
    token: (process.env.SHOPIFY_ADMIN_TOKEN ?? "").trim(),
    clientId: (process.env.SHOPIFY_CLIENT_ID ?? "").trim(),
    clientSecret: (process.env.SHOPIFY_CLIENT_SECRET ?? "").trim(),
    blogHandle: (process.env.SHOPIFY_BLOG_HANDLE ?? DEFAULT_BLOG_HANDLE).trim() || DEFAULT_BLOG_HANDLE,
  };
}

/** True when the store can authenticate via client_credentials (id + secret). */
function hasClientCredentials(env: ShopifyEnv): boolean {
  return env.clientId.length > 0 && env.clientSecret.length > 0;
}

/**
 * True when no usable credentials are configured — the client runs in mock
 * mode. Mock mode applies ONLY when there is neither a static token nor a
 * client_credentials pair.
 */
export function isMockMode(env: ShopifyEnv): boolean {
  return env.token.length === 0 && !hasClientCredentials(env);
}

// ---------------------------------------------------------------------------
// Access token resolution (static token OR OAuth client_credentials)
// ---------------------------------------------------------------------------

interface RawTokenResponse {
  readonly access_token?: unknown;
  readonly scope?: unknown;
  readonly expires_in?: unknown;
}

interface CachedToken {
  readonly value: string;
  /** Epoch ms after which the cached token must be refetched. */
  readonly expiresAt: number;
}

/** Module-level cache for client_credentials tokens (null until first fetch). */
let tokenCache: CachedToken | null = null;

/** Reset the in-memory token cache (test seam; not used by the UI). */
export function clearTokenCache(): void {
  tokenCache = null;
}

/**
 * Exchange SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET for a short-lived Admin
 * access token via the OAuth `client_credentials` grant, then cache it.
 *
 * This does NOT reuse `request()` — the token endpoint is unversioned, expects
 * a urlencoded body, and must not carry an X-Shopify-Access-Token header.
 */
async function fetchClientCredentialsToken(env: ShopifyEnv): Promise<string> {
  const url = `https://${env.shop}/admin/oauth/access_token`;
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: env.clientId,
    client_secret: env.clientSecret,
  });

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      cache: "no-store",
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Shopify token request failed: ${detail}`);
  }

  if (!response.ok) {
    const message = await extractErrorMessage(response);
    throw new Error(`Shopify token ${response.status}: ${message}`);
  }

  const data = (await response.json()) as RawTokenResponse;
  const accessToken = data.access_token;
  if (typeof accessToken !== "string" || accessToken.length === 0) {
    throw new Error("Shopify token response missing a valid access_token");
  }

  // Default to a conservative 1h lifetime if the field is absent/invalid.
  const expiresInSeconds =
    typeof data.expires_in === "number" && data.expires_in > 0
      ? data.expires_in
      : 3600;
  // Refetch ~2 min early to avoid using a token that expires mid-request.
  const expiresAt = Date.now() + Math.max(expiresInSeconds - 120, 0) * 1000;

  tokenCache = { value: accessToken, expiresAt };
  return accessToken;
}

/**
 * Resolve the Admin access token to use for the X-Shopify-Access-Token header.
 *
 * Order of precedence:
 *   1. Static SHOPIFY_ADMIN_TOKEN (legacy) — returned verbatim.
 *   2. Cached client_credentials token, if still valid.
 *   3. A fresh client_credentials token (fetched + cached).
 *   4. `null` — no credentials at all (mock mode).
 */
export async function getAccessToken(): Promise<string | null> {
  const env = readEnv();

  if (env.token.length > 0) return env.token;

  if (!hasClientCredentials(env)) return null;

  if (tokenCache !== null && Date.now() < tokenCache.expiresAt) {
    return tokenCache.value;
  }

  return fetchClientCredentialsToken(env);
}

// ---------------------------------------------------------------------------
// Raw Shopify shapes + mappers (pure)
// ---------------------------------------------------------------------------

interface RawBlog {
  readonly id: number;
  readonly handle: string;
  readonly title?: string;
}

interface RawArticle {
  readonly id: number;
  readonly title?: string;
  readonly body_html?: string | null;
  readonly summary_html?: string | null;
  readonly handle?: string;
  readonly author?: string;
  readonly tags?: string;
  readonly published_at?: string | null;
  readonly blog_id?: number;
  readonly updated_at?: string;
  readonly created_at?: string;
}

/** Parse Shopify's comma-joined tags string into a trimmed, non-empty array. */
function parseTags(tags: string | undefined): string[] {
  if (!tags) return [];
  return tags
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
}

/**
 * Map a raw Shopify article into the normalised `Article` UI type.
 *
 * SEO metafields are not part of the REST article JSON, so they default to ""
 * here; callers that loaded them pass `meta`.
 */
function toArticle(raw: RawArticle, meta?: SeoMeta): Article {
  const publishedAt = raw.published_at ?? null;
  return {
    id: String(raw.id),
    title: raw.title ?? "",
    bodyHtml: raw.body_html ?? "",
    summaryHtml: raw.summary_html ?? "",
    handle: raw.handle ?? "",
    author: raw.author ?? "",
    tags: parseTags(raw.tags),
    visible: publishedAt !== null,
    publishedAt,
    createdAt: raw.created_at ?? raw.updated_at ?? new Date().toISOString(),
    updatedAt: raw.updated_at ?? raw.created_at ?? new Date().toISOString(),
    metaTitle: meta?.metaTitle ?? "",
    metaDescription: meta?.metaDescription ?? "",
  };
}

/** Article columns shared by the create and update payloads. */
function toWritePayload(input: ArticleInput): Record<string, unknown> {
  return {
    title: input.title,
    body_html: input.bodyHtml,
    summary_html: input.summaryHtml,
    author: input.author,
    tags: input.tags.join(", "),
    published: input.visible,
  };
}

/** SEO metafields for a new article; blank fields are left unset. */
function toCreateMetafields(
  input: ArticleInput,
): Array<Record<string, unknown>> {
  return [
    { key: META_TITLE_KEY, value: input.metaTitle },
    { key: META_DESCRIPTION_KEY, value: input.metaDescription },
  ]
    .filter((field) => field.value)
    .map((field) => ({
      namespace: META_NAMESPACE,
      ...field,
      type: "single_line_text_field",
    }));
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

export type Method = "GET" | "POST" | "PUT" | "DELETE";

async function extractErrorMessage(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.length > 0 ? text : response.statusText;
  } catch {
    return response.statusText;
  }
}

export async function request(
  env: ShopifyEnv,
  method: Method,
  path: string,
  body?: Record<string, unknown>,
): Promise<unknown> {
  const token = await getAccessToken();
  if (token === null) {
    // Guard: request() is only reached in real mode, so a null token here is a
    // misconfiguration rather than the normal mock path.
    throw new Error("Shopify access token unavailable — check credentials");
  }

  const url = `https://${env.shop}/admin/api/${API_VERSION}${path}`;
  const response = await fetch(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": token,
    },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });

  if (!response.ok) {
    const message = await extractErrorMessage(response);
    throw new Error(`Shopify ${response.status}: ${message}`);
  }

  if (response.status === 204) return null;
  return response.json();
}

/**
 * Tek sayfada istenecek en fazla makale.
 *
 * REST Admin API bir sayfada en fazla 250 kayit veriyor. Blog bunu asarsa
 * liste sessizce kesilir; `getBlogHealth` o durumda sayiyi "en az" olarak
 * sunmali. Bugun blogda bir avuc makale var, tavan uzak.
 */
const ARTICLE_PAGE_LIMIT = 250;

/** Resolve the numeric blog id whose handle matches SHOPIFY_BLOG_HANDLE. */
async function resolveBlogId(env: ShopifyEnv): Promise<number> {
  const data = (await request(env, "GET", "/blogs.json")) as { blogs?: RawBlog[] };
  const blogs = data.blogs ?? [];
  const match = blogs.find((blog) => blog.handle === env.blogHandle);
  if (!match) {
    throw new Error(
      `Shopify 404: no blog found with handle "${env.blogHandle}"`,
    );
  }
  return match.id;
}

// ---------------------------------------------------------------------------
// Mock data (used when no admin token is set)
// ---------------------------------------------------------------------------

const NOW = "2026-07-10T09:00:00Z";

const MOCK_ARTICLES: Article[] = [
  {
    id: "1001",
    title: "Natural Baby & Pregnancy Skincare: A UK Parent's Guide",
    bodyHtml:
      "<p>Gentle, plant-based routines trusted by UK parents through pregnancy and beyond.</p>",
    summaryHtml:
      "<p>How to build a calm, natural skincare routine for pregnancy and little ones.</p>",
    handle: "natural-baby-pregnancy-skincare-uk-guide",
    author: "INature UK",
    tags: ["baby", "pregnancy", "natural"],
    visible: true,
    publishedAt: "2026-06-02T09:00:00Z",
    createdAt: "2026-06-02T09:00:00Z",
    updatedAt: "2026-06-28T14:20:00Z",
    metaTitle: "Natural Baby & Pregnancy Skincare | INature UK",
    metaDescription: "Gentle, natural skincare for pregnancy and baby.",
  },
  {
    id: "1002",
    title: "How to Use the INCIA SOS Stick",
    bodyHtml:
      "<p>A step-by-step guide to targeted relief with the INCIA SOS Stick.</p>",
    summaryHtml:
      "<p>Get the most from your SOS Stick with these simple everyday tips.</p>",
    handle: "how-to-use-incia-sos-stick",
    author: "INature UK",
    tags: ["how-to", "incia", "sos-stick"],
    visible: true,
    publishedAt: "2026-06-15T09:00:00Z",
    createdAt: "2026-06-15T09:00:00Z",
    updatedAt: "2026-07-01T11:05:00Z",
    metaTitle: "How to Use the INCIA SOS Stick",
    metaDescription: "A step-by-step guide to the INCIA SOS Stick.",
  },
  {
    id: "1003",
    title: "Managing Eczema: A Gentle Skincare Approach",
    bodyHtml:
      "<p>Soothe sensitive, eczema-prone skin with a gentle, fragrance-conscious routine.</p>",
    summaryHtml:
      "<p>Practical, dermatology-aware steps for calming eczema-prone skin.</p>",
    handle: "managing-eczema-gentle-skincare",
    author: "INature UK",
    tags: ["eczema", "sensitive-skin", "natural"],
    visible: true,
    publishedAt: "2026-06-22T09:00:00Z",
    createdAt: "2026-06-22T09:00:00Z",
    updatedAt: "2026-07-05T16:40:00Z",
    metaTitle: "",
    metaDescription: "",
  },
  {
    id: "1004",
    title: "Draft: Autumn Skincare Switch-Up (Coming Soon)",
    bodyHtml:
      "<p>Work-in-progress guide to adjusting your routine for cooler UK weather.</p>",
    summaryHtml: "<p>Seasonal tips for the transition into autumn — still in edit.</p>",
    handle: "autumn-skincare-switch-up-draft",
    author: "INature UK",
    tags: ["seasonal", "draft"],
    visible: false,
    publishedAt: null,
    createdAt: "2026-07-11T08:15:00Z",
    updatedAt: "2026-07-11T08:15:00Z",
    metaTitle: "",
    metaDescription: "",
  },
];

function findMock(id: string): Article | undefined {
  return MOCK_ARTICLES.find((article) => article.id === id);
}

/** Echo editor input back as a full `Article` (mock create/update). */
function mockFromInput(id: string, input: ArticleInput): Article {
  return {
    id,
    title: input.title,
    bodyHtml: input.bodyHtml,
    summaryHtml: input.summaryHtml,
    handle: input.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, ""),
    author: input.author,
    tags: input.tags,
    visible: input.visible,
    publishedAt: input.visible ? NOW : null,
    createdAt: NOW,
    updatedAt: NOW,
    metaTitle: input.metaTitle ?? "",
    metaDescription: input.metaDescription ?? "",
  };
}

export function warnMock(): void {
  console.warn(
    "[shopify] no credentials (SHOPIFY_ADMIN_TOKEN or SHOPIFY_CLIENT_ID/SECRET) — using mock data",
  );
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function listArticles(): Promise<Article[]> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    return MOCK_ARTICLES;
  }

  const blogId = await resolveBlogId(env);
  // Shopify'in varsayilani 50. Panel taslak sayisini "bekleyen is" olarak
  // sunuyor, dolayisiyla eksik bir liste yanlis bir sayi demek; 250 REST'in
  // tek sayfada verdigi tavan ve products.json ile ayni siniri kullaniyoruz.
  const data = (await request(
    env,
    "GET",
    `/blogs/${blogId}/articles.json?limit=${ARTICLE_PAGE_LIMIT}`,
  )) as { articles?: RawArticle[] };
  return (data.articles ?? []).map((raw) => toArticle(raw));
}

export async function getArticle(id: string): Promise<Article | null> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    const existing = findMock(id);
    if (existing) return existing;
    // Synthesize a plausible article so detail/edit views are navigable.
    return {
      id,
      title: "Untitled article",
      bodyHtml: "",
      summaryHtml: "",
      handle: `article-${id}`,
      author: "INature UK",
      tags: [],
      visible: false,
      publishedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      metaTitle: "",
      metaDescription: "",
    };
  }

  const blogId = await resolveBlogId(env);
  try {
    // A failed metafield read fails the whole load on purpose: an editor that
    // opened with the SEO fields blank would look like an article without any.
    const [data, metafields] = await Promise.all([
      request(env, "GET", `/blogs/${blogId}/articles/${id}.json`) as Promise<{
        article?: RawArticle;
      }>,
      fetchSeoMetafields(env, `/articles/${id}`),
    ]);
    return data.article
      ? toArticle(data.article, toSeoMeta(metafields))
      : null;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Shopify 404")) {
      return null;
    }
    throw error;
  }
}

export async function createArticle(input: ArticleInput): Promise<Article> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    return mockFromInput(String(Date.now()), input);
  }

  const blogId = await resolveBlogId(env);
  const metafields = toCreateMetafields(input);
  const data = (await request(env, "POST", `/blogs/${blogId}/articles.json`, {
    article: {
      ...toWritePayload(input),
      ...(metafields.length > 0 ? { metafields } : {}),
    },
  })) as { article: RawArticle };
  return toArticle(data.article, {
    metaTitle: input.metaTitle ?? "",
    metaDescription: input.metaDescription ?? "",
  });
}

export async function updateArticle(
  id: string,
  input: ArticleInput,
): Promise<Article> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    return mockFromInput(id, input);
  }

  const blogId = await resolveBlogId(env);
  const numericId = Number(id);

  // SEO first, article second: the article write is what can publish the post,
  // so a failed SEO write must stop it from going live with the old tags.
  const meta = await writeArticleSeo(env, id, input);

  const data = (await request(
    env,
    "PUT",
    `/blogs/${blogId}/articles/${id}.json`,
    { article: { id: numericId, ...toWritePayload(input) } },
  )) as { article: RawArticle };
  return toArticle(data.article, meta);
}

/**
 * Bring an article's SEO metafields in line with the editor input and return
 * the resulting values. A key the caller left out is not touched; a blank one
 * is removed, since Shopify does not store empty metafield values. Unchanged
 * values are skipped.
 */
async function writeArticleSeo(
  env: ShopifyEnv,
  id: string,
  input: ArticleInput,
): Promise<SeoMeta> {
  const owner = `/articles/${id}`;
  const existing = await fetchSeoMetafields(env, owner);
  const current = toSeoMeta(existing);

  const sync = async (key: string, stored: string, next?: string) => {
    if (next === undefined || next === stored) return stored;
    if (next !== "") {
      await upsertSeoMetafield(env, owner, existing, key, next);
    } else {
      const match = existing.find((m) => m.key === key);
      if (match) await request(env, "DELETE", `/metafields/${match.id}.json`);
    }
    return next;
  };

  return {
    metaTitle: await sync(META_TITLE_KEY, current.metaTitle, input.metaTitle),
    metaDescription: await sync(
      META_DESCRIPTION_KEY,
      current.metaDescription,
      input.metaDescription,
    ),
  };
}

export async function deleteArticle(id: string): Promise<void> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    return;
  }

  const blogId = await resolveBlogId(env);
  await request(env, "DELETE", `/blogs/${blogId}/articles/${id}.json`);
}

// ---------------------------------------------------------------------------
// Products — raw Shopify shapes + mappers (pure)
// ---------------------------------------------------------------------------

interface RawProductImage {
  readonly id: number;
  readonly src?: string;
  readonly alt?: string | null;
  readonly position?: number;
}

interface RawVariant {
  readonly id: number;
  readonly price?: string;
  readonly sku?: string | null;
  readonly barcode?: string | null;
  /** Shipping weight in grams. Shopify sends 0 when the field was left blank. */
  readonly grams?: number;
  readonly requires_shipping?: boolean;
}

interface RawProduct {
  readonly id: number;
  readonly title?: string;
  readonly handle?: string;
  readonly status?: string;
  readonly body_html?: string | null;
  readonly product_type?: string;
  readonly tags?: string;
  readonly variants?: RawVariant[];
  readonly image?: RawProductImage | null;
  readonly images?: RawProductImage[];
}

/** A raw Shopify metafield (subset used for SEO title/description tags). */
interface RawMetafield {
  readonly id: number;
  readonly namespace?: string;
  readonly key?: string;
  readonly value?: string;
}

/** Map a raw Shopify product image into the normalised `ProductImage` type. */
function toProductImage(raw: RawProductImage): ProductImage {
  return {
    id: String(raw.id),
    src: raw.src ?? "",
    alt: raw.alt ?? null,
    position: raw.position ?? 0,
  };
}

/**
 * SEO metafields resolved out-of-band (from a separate metafields fetch or from
 * create input), merged onto the mapped record by `toProduct` / `toArticle`.
 */
interface SeoMeta {
  readonly metaTitle: string;
  readonly metaDescription: string;
}

/**
 * Map a raw Shopify product into the normalised `Product` UI type.
 *
 * `product_type`, `tags`, and the first variant's price/id come inline from the
 * REST product JSON (both `/products.json` and `/products/{id}.json` include
 * them). SEO metafields are NOT part of that JSON, so `metaTitle` /
 * `metaDescription` default to "" here — callers that have them (getProduct,
 * createProduct) pass `meta` to fill them in.
 */
function toProduct(raw: RawProduct, meta?: SeoMeta): Product {
  const images = (raw.images ?? []).map(toProductImage);
  const firstVariant = raw.variants?.[0];
  return {
    id: String(raw.id),
    title: raw.title ?? "",
    handle: raw.handle ?? "",
    status: raw.status ?? "",
    bodyHtml: raw.body_html ?? "",
    productType: raw.product_type ?? "",
    tags: parseTags(raw.tags),
    price: firstVariant?.price ?? "",
    variantId: firstVariant !== undefined ? String(firstVariant.id) : "",
    metaTitle: meta?.metaTitle ?? "",
    metaDescription: meta?.metaDescription ?? "",
    featuredImage: raw.image?.src ?? null,
    images,
  };
}

/**
 * Build the product-level Shopify write payload (`product: {...}`) from patch
 * input. Only maps the columns that live on the product resource itself —
 * price (variant) and SEO metafields are written via separate requests.
 */
function toProductWritePayload(
  id: string,
  input: ProductUpdateInput,
): Record<string, unknown> {
  return {
    id: Number(id),
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.bodyHtml !== undefined ? { body_html: input.bodyHtml } : {}),
    ...(input.productType !== undefined
      ? { product_type: input.productType }
      : {}),
    ...(input.tags !== undefined ? { tags: input.tags.join(", ") } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
  };
}

// ---------------------------------------------------------------------------
// Products — mock data (used when no admin token is set)
// ---------------------------------------------------------------------------

const MOCK_PRODUCTS: Product[] = [
  {
    id: "2001",
    title: "Rose & Hyaluronic Acid Serum",
    handle: "rose-hyaluronic-acid-serum",
    status: "active",
    bodyHtml:
      "<p>A lightweight, plant-based serum pairing Damask rose with hyaluronic acid for deep, calm hydration.</p>",
    productType: "Serum",
    tags: ["hydration", "rose", "hyaluronic-acid"],
    price: "24.00",
    variantId: "4001",
    metaTitle: "Rose & Hyaluronic Acid Serum | INature UK",
    metaDescription:
      "A plant-based Damask rose and hyaluronic acid serum for deep, calm hydration. Pure Turkish skincare, naturally British.",
    featuredImage:
      "https://images.unsplash.com/photo-1620916566398-39f1143ab7be",
    images: [
      {
        id: "3001",
        src: "https://images.unsplash.com/photo-1620916566398-39f1143ab7be",
        alt: "Rose & Hyaluronic Acid Serum bottle",
        position: 1,
      },
      {
        id: "3002",
        src: "https://images.unsplash.com/photo-1556228720-195a672e8a03",
        alt: "Serum texture swatch",
        position: 2,
      },
    ],
  },
  {
    id: "2002",
    title: "INCIA SOS Stick",
    handle: "incia-sos-stick",
    status: "active",
    bodyHtml:
      "<p>Targeted, on-the-go relief for stressed skin — a pocket-sized balm stick with soothing botanicals.</p>",
    productType: "Balm",
    tags: ["sos", "on-the-go", "soothing"],
    price: "14.50",
    variantId: "4002",
    metaTitle: "INCIA SOS Stick | INature UK",
    metaDescription:
      "A pocket-sized balm stick for targeted, on-the-go relief for stressed skin, with soothing botanicals.",
    featuredImage:
      "https://images.unsplash.com/photo-1608248543803-ba4f8c70ae0b",
    images: [
      {
        id: "3003",
        src: "https://images.unsplash.com/photo-1608248543803-ba4f8c70ae0b",
        alt: "INCIA SOS Stick",
        position: 1,
      },
    ],
  },
  {
    id: "2003",
    title: "Gentle Cleansing Gel",
    handle: "gentle-cleansing-gel",
    status: "draft",
    bodyHtml:
      "<p>A fragrance-conscious daily cleanser that lifts impurities without stripping sensitive, eczema-prone skin.</p>",
    productType: "Cleanser",
    tags: ["sensitive-skin", "cleanser", "fragrance-conscious"],
    price: "16.00",
    variantId: "4003",
    metaTitle: "",
    metaDescription: "",
    featuredImage: null,
    images: [],
  },
];

function findMockProduct(id: string): Product | undefined {
  return MOCK_PRODUCTS.find((product) => product.id === id);
}

/** A fully-populated blank product used to seed mock synthesis. */
function emptyMockProduct(id: string): Product {
  return {
    id,
    title: "Untitled product",
    handle: `product-${id}`,
    status: "draft",
    bodyHtml: "",
    productType: "",
    tags: [],
    price: "",
    variantId: "",
    metaTitle: "",
    metaDescription: "",
    featuredImage: null,
    images: [],
  };
}

/** Merge a patch input over an existing (or synthesized) mock product. */
function mockProductFromInput(id: string, input: ProductUpdateInput): Product {
  const existing = findMockProduct(id) ?? emptyMockProduct(id);
  return {
    ...existing,
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.bodyHtml !== undefined ? { bodyHtml: input.bodyHtml } : {}),
    ...(input.productType !== undefined
      ? { productType: input.productType }
      : {}),
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.price !== undefined ? { price: input.price } : {}),
    ...(input.metaTitle !== undefined ? { metaTitle: input.metaTitle } : {}),
    ...(input.metaDescription !== undefined
      ? { metaDescription: input.metaDescription }
      : {}),
  };
}

/** Synthesize a mock `Product` from create input (fake id, echoes the input). */
function mockProductFromCreate(id: string, input: ProductCreateInput): Product {
  const base = emptyMockProduct(id);
  const slug = input.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return {
    ...base,
    title: input.title,
    handle: slug.length > 0 ? slug : base.handle,
    status: input.status ?? "draft",
    bodyHtml: input.bodyHtml ?? "",
    productType: input.productType ?? "",
    tags: input.tags ?? [],
    price: input.price ?? "",
    metaTitle: input.metaTitle ?? "",
    metaDescription: input.metaDescription ?? "",
  };
}

// ---------------------------------------------------------------------------
// SEO metafields (global.title_tag / global.description_tag)
// ---------------------------------------------------------------------------

const META_NAMESPACE = "global";
const META_TITLE_KEY = "title_tag";
const META_DESCRIPTION_KEY = "description_tag";

/** Read the `global` metafields of `/products/{id}` or `/articles/{id}`. */
async function fetchSeoMetafields(
  env: ShopifyEnv,
  owner: string,
): Promise<RawMetafield[]> {
  const data = (await request(
    env,
    "GET",
    `${owner}/metafields.json?namespace=${META_NAMESPACE}`,
  )) as { metafields?: RawMetafield[] };
  return data.metafields ?? [];
}

/** Resolve title_tag / description_tag, "" for any tag that is absent. */
function toSeoMeta(metafields: RawMetafield[]): SeoMeta {
  const valueOf = (key: string) =>
    metafields.find((m) => m.key === key)?.value ?? "";
  return {
    metaTitle: valueOf(META_TITLE_KEY),
    metaDescription: valueOf(META_DESCRIPTION_KEY),
  };
}

/**
 * Upsert one global SEO metafield on a product or article: PUT by id when it
 * already exists, otherwise POST a new one. Callers pre-fetch the existing
 * metafields to avoid a round-trip per key.
 */
async function upsertSeoMetafield(
  env: ShopifyEnv,
  owner: string,
  existing: RawMetafield[],
  key: string,
  value: string,
): Promise<void> {
  const match = existing.find(
    (m) => m.namespace === META_NAMESPACE && m.key === key,
  );
  if (match !== undefined) {
    // On update send only { id, value }: namespace/key are immutable and
    // asserting `type` risks a 422 if the stored metafield uses a different
    // text type (e.g. Shopify's SEO editor storing a multi_line description).
    await request(env, "PUT", `/metafields/${match.id}.json`, {
      metafield: { id: match.id, value },
    });
  } else {
    await request(env, "POST", `${owner}/metafields.json`, {
      metafield: {
        namespace: META_NAMESPACE,
        key,
        value,
        type: "single_line_text_field",
      },
    });
  }
}

// ---------------------------------------------------------------------------
// Products — public API
// ---------------------------------------------------------------------------

export async function listProducts(): Promise<Product[]> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    return MOCK_PRODUCTS;
  }

  const data = (await request(env, "GET", "/products.json?limit=250")) as {
    products?: RawProduct[];
  };
  return (data.products ?? []).map((raw) => toProduct(raw));
}

export async function getProduct(id: string): Promise<Product | null> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    const existing = findMockProduct(id);
    if (existing) return existing;
    // Synthesize a plausible product so detail/edit views are navigable.
    return emptyMockProduct(id);
  }

  try {
    const data = (await request(env, "GET", `/products/${id}.json`)) as {
      product?: RawProduct;
    };
    if (!data.product) return null;
    const meta = toSeoMeta(await fetchSeoMetafields(env, `/products/${id}`));
    return toProduct(data.product, meta);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Shopify 404")) {
      return null;
    }
    throw error;
  }
}

export async function createProduct(
  input: ProductCreateInput,
): Promise<Product> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    return mockProductFromCreate(String(Date.now()), input);
  }

  // Build the create payload. Only include fields the caller provided; `status`
  // defaults to "draft" so new products never publish accidentally.
  const metafields = [] as Array<Record<string, unknown>>;
  if (input.metaTitle !== undefined) {
    metafields.push({
      namespace: META_NAMESPACE,
      key: META_TITLE_KEY,
      value: input.metaTitle,
      type: "single_line_text_field",
    });
  }
  if (input.metaDescription !== undefined) {
    metafields.push({
      namespace: META_NAMESPACE,
      key: META_DESCRIPTION_KEY,
      value: input.metaDescription,
      type: "single_line_text_field",
    });
  }

  const product: Record<string, unknown> = {
    title: input.title,
    status: input.status ?? "draft",
    ...(input.bodyHtml !== undefined ? { body_html: input.bodyHtml } : {}),
    ...(input.productType !== undefined
      ? { product_type: input.productType }
      : {}),
    ...(input.tags !== undefined ? { tags: input.tags.join(", ") } : {}),
    ...(input.price !== undefined ? { variants: [{ price: input.price }] } : {}),
    ...(metafields.length > 0 ? { metafields } : {}),
  };

  const data = (await request(env, "POST", "/products.json", {
    product,
  })) as { product: RawProduct };

  // Re-read so variants + metafields are fully populated in the returned shape.
  const created = await getProduct(String(data.product.id));
  if (created) return created;
  // Fallback: map the create response and layer on the input's meta values.
  return toProduct(data.product, {
    metaTitle: input.metaTitle ?? "",
    metaDescription: input.metaDescription ?? "",
  });
}

export async function updateProduct(
  id: string,
  input: ProductUpdateInput,
): Promise<Product> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    return mockProductFromInput(id, input);
  }

  // 1. Product-level columns (title, body, product_type, tags, status).
  //    Skip the PUT entirely when only price/meta changed.
  const hasProductLevel =
    input.title !== undefined ||
    input.bodyHtml !== undefined ||
    input.productType !== undefined ||
    input.tags !== undefined ||
    input.status !== undefined;
  if (hasProductLevel) {
    await request(env, "PUT", `/products/${id}.json`, {
      product: toProductWritePayload(id, input),
    });
  }

  // 2. Price — lives on the first variant, whose id isn't in the input. Fetch
  //    the product to discover it, then PUT the variant.
  if (input.price !== undefined) {
    const data = (await request(env, "GET", `/products/${id}.json`)) as {
      product?: RawProduct;
    };
    const variantId = data.product?.variants?.[0]?.id;
    if (variantId !== undefined) {
      await request(env, "PUT", `/variants/${variantId}.json`, {
        variant: { id: variantId, price: input.price },
      });
    }
  }

  // 3. SEO metafields — upsert only the keys the caller provided.
  if (input.metaTitle !== undefined || input.metaDescription !== undefined) {
    const owner = `/products/${id}`;
    const existing = await fetchSeoMetafields(env, owner);
    if (input.metaTitle !== undefined) {
      await upsertSeoMetafield(
        env,
        owner,
        existing,
        META_TITLE_KEY,
        input.metaTitle,
      );
    }
    if (input.metaDescription !== undefined) {
      await upsertSeoMetafield(
        env,
        owner,
        existing,
        META_DESCRIPTION_KEY,
        input.metaDescription,
      );
    }
  }

  // Re-read so the returned product reflects variant price + metafields, which
  // the individual write responses don't include.
  const updated = await getProduct(id);
  if (updated) return updated;
  throw new Error(`Shopify 404: product ${id} not found after update`);
}

export async function addProductImage(
  productId: string,
  opts: { attachment?: string; src?: string; alt?: string },
): Promise<ProductImage> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    return {
      id: String(Date.now()),
      src: opts.src ?? "",
      alt: opts.alt ?? null,
      position: 0,
    };
  }

  const image: Record<string, unknown> = {
    ...(opts.attachment !== undefined ? { attachment: opts.attachment } : {}),
    ...(opts.src !== undefined ? { src: opts.src } : {}),
    ...(opts.alt !== undefined ? { alt: opts.alt } : {}),
  };
  const data = (await request(
    env,
    "POST",
    `/products/${productId}/images.json`,
    { image },
  )) as { image: RawProductImage };
  return toProductImage(data.image);
}

export async function deleteProduct(id: string): Promise<void> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    return;
  }

  await request(env, "DELETE", `/products/${id}.json`);
}

export async function deleteProductImage(
  productId: string,
  imageId: string,
): Promise<void> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    return;
  }

  await request(
    env,
    "DELETE",
    `/products/${productId}/images/${imageId}.json`,
  );
}

export async function reorderProductImages(
  productId: string,
  imageIds: string[],
): Promise<void> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    return;
  }

  const images = imageIds.map((imageId, index) => ({
    id: Number(imageId),
    position: index + 1,
  }));
  await request(env, "PUT", `/products/${productId}.json`, {
    product: { id: Number(productId), images },
  });
}

// ---------------------------------------------------------------------------
// GraphQL (store checks)
// ---------------------------------------------------------------------------

/**
 * GraphQL transport, alongside the REST `request()` above rather than replacing it.
 *
 * The rest of this file is REST because that is what the article and product
 * editors need. The store checks are here instead for two reasons that are not
 * a matter of taste:
 *
 * - Discounts are unreachable over REST with the scopes this app holds.
 *   `/price_rules.json` answers 403 "requires merchant approval for
 *   read_price_rules scope", while the GraphQL `codeDiscountNodes` field is
 *   covered by `write_discounts`, which is granted.
 * - The product checks need the SEO description, and REST only carries it as a
 *   metafield fetched per product. That is one request per product on a page
 *   that already reads the whole catalogue. GraphQL returns it inline.
 *
 * Token handling is shared with REST, so there is one auth path, not two.
 */
async function graphqlRequest<T>(
  env: ShopifyEnv,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<T> {
  const token = await getAccessToken();
  if (token === null) {
    throw new Error("Shopify access token unavailable — check credentials");
  }

  const response = await fetch(
    `https://${env.shop}/admin/api/${API_VERSION}/graphql.json`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": token,
      },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
    },
  );

  if (!response.ok) {
    const message = await extractErrorMessage(response);
    throw new Error(`Shopify ${response.status}: ${message}`);
  }

  const payload = (await response.json()) as {
    data?: T;
    errors?: { message?: string }[];
  };

  // A GraphQL error arrives with HTTP 200, so the status check above misses it.
  if (payload.errors && payload.errors.length > 0) {
    const first = payload.errors[0]?.message ?? "unknown GraphQL error";
    throw new Error(`Shopify GraphQL: ${first}`);
  }
  if (!payload.data) throw new Error("Shopify GraphQL: empty response");

  return payload.data;
}

/** Shopify reports weight in the merchant's chosen unit; the checks want grams. */
const WEIGHT_IN_GRAMS: Record<string, number> = {
  GRAMS: 1,
  KILOGRAMS: 1000,
  OUNCES: 28.349523125,
  POUNDS: 453.59237,
};

function toGrams(value: number, unit: string): number | null {
  const factor = WEIGHT_IN_GRAMS[unit];
  if (factor === undefined) return null;
  const grams = value * factor;
  // Shopify stores an unset weight as 0, so 0 and "blank" cannot be told apart.
  return grams > 0 ? grams : null;
}

const AUDIT_PRODUCTS_QUERY = `
  query AuditProducts($cursor: String) {
    products(first: 100, after: $cursor, query: "status:active") {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        title
        handle
        status
        seo { title description }
        variants(first: 50) {
          nodes {
            id
            sku
            barcode
            inventoryQuantity
            inventoryItem {
              requiresShipping
              tracked
              measurement { weight { value unit } }
            }
          }
        }
      }
    }
  }
`;

interface RawAuditProductsResponse {
  readonly products: {
    readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null };
    readonly nodes: readonly {
      readonly id: string;
      readonly title?: string;
      readonly handle?: string;
      readonly status?: string;
      readonly seo?: {
        readonly title?: string | null;
        readonly description?: string | null;
      } | null;
      readonly variants: {
        readonly nodes: readonly {
          readonly id: string;
          readonly sku?: string | null;
          readonly barcode?: string | null;
          readonly inventoryQuantity?: number | null;
          readonly inventoryItem?: {
            readonly requiresShipping?: boolean;
            readonly tracked?: boolean;
            readonly measurement?: {
              readonly weight?: { readonly value?: number; readonly unit?: string } | null;
            } | null;
          } | null;
        }[];
      };
    }[];
  };
}

/** Pagination guard: 100 products a page, so this covers 1000 before giving up. */
const MAX_PAGES = 10;

/**
 * Active products with the variant detail the store checks read.
 *
 * Only active products: a draft or archived product with a missing barcode is
 * not a problem anyone needs to see on a dashboard, and including them would
 * bury the live catalogue in noise.
 */
export async function listAuditProducts(): Promise<AuditProduct[]> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    return MOCK_AUDIT_PRODUCTS;
  }

  const collected: AuditProduct[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const data: RawAuditProductsResponse = await graphqlRequest<RawAuditProductsResponse>(
      env,
      AUDIT_PRODUCTS_QUERY,
      { cursor },
    );

    for (const node of data.products.nodes) {
      collected.push({
        id: node.id,
        title: node.title ?? "",
        handle: node.handle ?? "",
        status: node.status ?? "",
        metaTitle: node.seo?.title ?? "",
        metaDescription: node.seo?.description ?? "",
        variants: node.variants.nodes.map((variant) => {
          const weight = variant.inventoryItem?.measurement?.weight;
          return {
            id: variant.id,
            sku: variant.sku ?? "",
            barcode: variant.barcode ?? "",
            grams:
              weight?.value !== undefined && weight.unit !== undefined
                ? toGrams(weight.value, weight.unit)
                : null,
            requiresShipping: variant.inventoryItem?.requiresShipping ?? true,
            // Shopify still reports a quantity for an untracked variant, and
            // it is meaningless there, so untracked is normalised to null
            // rather than letting a stray 0 read as "out of stock".
            inventoryQuantity:
              variant.inventoryItem?.tracked === true
                ? variant.inventoryQuantity ?? 0
                : null,
          };
        }),
      });
    }

    if (!data.products.pageInfo.hasNextPage) return collected;
    cursor = data.products.pageInfo.endCursor;
  }

  return collected;
}

const DISCOUNT_CODES_QUERY = `
  query DiscountCodes($cursor: String) {
    codeDiscountNodes(first: 100, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        codeDiscount {
          __typename
          ... on DiscountCodeBasic {
            title
            status
            endsAt
            usageLimit
            appliesOncePerCustomer
            asyncUsageCount
            customerGets {
              value {
                __typename
                ... on DiscountPercentage { percentage }
                ... on DiscountAmount { amount { amount } }
              }
            }
            minimumRequirement {
              __typename
              ... on DiscountMinimumSubtotal {
                greaterThanOrEqualToSubtotal { amount }
              }
            }
          }
        }
      }
    }
  }
`;

interface RawDiscountValue {
  readonly __typename?: string;
  readonly percentage?: number;
  readonly amount?: { readonly amount?: string };
}

interface RawCodeDiscount {
  readonly __typename?: string;
  readonly title?: string;
  readonly status?: string;
  readonly endsAt?: string | null;
  readonly usageLimit?: number | null;
  readonly appliesOncePerCustomer?: boolean;
  readonly asyncUsageCount?: number;
  readonly customerGets?: { readonly value?: RawDiscountValue } | null;
  readonly minimumRequirement?: {
    readonly __typename?: string;
    readonly greaterThanOrEqualToSubtotal?: { readonly amount?: string };
  } | null;
}

interface RawDiscountCodesResponse {
  readonly codeDiscountNodes: {
    readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null };
    readonly nodes: readonly {
      readonly id: string;
      readonly codeDiscount: RawCodeDiscount;
    }[];
  };
}

function toNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Every code discount in the store, whatever its status.
 *
 * Expired and scheduled codes come back too. The checks filter to active ones,
 * but the counts on the page read better when the total is known: "20 of 33
 * active codes" says more than "20 codes".
 *
 * Only `DiscountCodeBasic` is unpacked. Free-shipping and buy-x-get-y codes
 * come back as other types with no percentage or minimum to read, so they are
 * skipped rather than reported with empty fields that would look like faults.
 */
export async function listDiscountCodes(): Promise<DiscountCode[]> {
  const env = readEnv();
  if (isMockMode(env)) {
    warnMock();
    return MOCK_DISCOUNT_CODES;
  }

  const collected: DiscountCode[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const data: RawDiscountCodesResponse = await graphqlRequest<RawDiscountCodesResponse>(
      env,
      DISCOUNT_CODES_QUERY,
      { cursor },
    );

    for (const node of data.codeDiscountNodes.nodes) {
      const discount = node.codeDiscount;
      if (discount.__typename !== "DiscountCodeBasic") continue;

      const value = discount.customerGets?.value;
      collected.push({
        id: node.id,
        title: discount.title ?? "",
        status: discount.status ?? "",
        endsAt: discount.endsAt ?? null,
        usageLimit: discount.usageLimit ?? null,
        appliesOncePerCustomer: discount.appliesOncePerCustomer ?? false,
        usageCount: discount.asyncUsageCount ?? 0,
        percentage: value?.percentage ?? null,
        fixedAmount: toNumber(value?.amount?.amount),
        minimumSubtotal: toNumber(
          discount.minimumRequirement?.greaterThanOrEqualToSubtotal?.amount,
        ),
      });
    }

    if (!data.codeDiscountNodes.pageInfo.hasNextPage) return collected;
    cursor = data.codeDiscountNodes.pageInfo.endCursor;
  }

  return collected;
}

/**
 * Mock fixtures for the store checks.
 *
 * Deliberately not a clean catalogue. Each of the checks has one offender here
 * so the page can be seen doing its job without credentials, which is the only
 * way to tell "no findings" from "the check never ran".
 */
const MOCK_AUDIT_PRODUCTS: AuditProduct[] = [
  {
    id: "gid://shopify/Product/1",
    title: "INCIA Natural Baby Oil 110ml",
    handle: "incia-natural-baby-oil",
    status: "ACTIVE",
    metaTitle: "Natural Baby Oil for Everyday Use",
    metaDescription: "A gentle baby oil for everyday use.",
    variants: [
      { id: "gid://shopify/ProductVariant/1", sku: "MINC-000033", barcode: "8680551230019", grams: 145, requiresShipping: true, inventoryQuantity: 24 },
    ],
  },
  {
    // Weighs half what it claims to hold: the shape of a mistyped volume.
    id: "gid://shopify/Product/2",
    title: "INCIA Nourishing Gel for Dry Skin 150ml",
    handle: "incia-cream-for-dry-skin-and-eczema",
    status: "ACTIVE",
    metaTitle: "",
    metaDescription: "A rich hydrating gel for very dry skin.",
    variants: [
      { id: "gid://shopify/ProductVariant/2", sku: "MINC-000112", barcode: "", grams: 75, requiresShipping: true, inventoryQuantity: 0 },
    ],
  },
  {
    id: "gid://shopify/Product/3",
    title: "INCIA Natural Toothpaste 50ml",
    handle: "incia-natural-toothpaste",
    status: "ACTIVE",
    metaTitle: "",
    metaDescription: "",
    variants: [
      { id: "gid://shopify/ProductVariant/3", sku: "MINC-000118", barcode: "", grams: 100, requiresShipping: true, inventoryQuantity: 3 },
    ],
  },
];

const MOCK_DISCOUNT_CODES: DiscountCode[] = [
  {
    id: "gid://shopify/DiscountCodeNode/1",
    title: "WELCOME15",
    status: "ACTIVE",
    endsAt: "2027-03-31T23:00:00Z",
    usageLimit: 500,
    appliesOncePerCustomer: true,
    usageCount: 12,
    percentage: 0.15,
    fixedAmount: null,
    minimumSubtotal: 20,
  },
  {
    // Open-ended, unlimited, no minimum: every guard missing at once.
    id: "gid://shopify/DiscountCodeNode/2",
    title: "FRIEND50",
    status: "ACTIVE",
    endsAt: null,
    usageLimit: null,
    appliesOncePerCustomer: false,
    usageCount: 0,
    percentage: 0.5,
    fixedAmount: null,
    minimumSubtotal: null,
  },
];
