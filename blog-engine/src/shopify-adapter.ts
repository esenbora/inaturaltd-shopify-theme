import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type {
  BlogPostContent,
  BlogTopic,
  GeneratedTopic,
  StorageAdapter,
  StoredPost,
} from "blog-automation";
import type { ProductImage, ProductInfo } from "./kit-checks.js";
import type { ProductSource } from "./topics.js";

const DEFAULT_API_VERSION = "2024-10";
const DEFAULT_BLOG_TITLE = "Journal";
const DEFAULT_RETRIES = 3;

export interface ShopifyAdapterConfig {
  shop: string;
  accessToken: string;
  blogHandle: string;
  blogTitle?: string;
  blogId?: string;
  apiVersion?: string;
  dryRun?: boolean;
  coverImageUrl?: string | null;
  maxRetries?: number;
}

export class ShopifyAdapter implements StorageAdapter {
  private readonly shopDomain: string;
  private readonly accessToken: string;
  private readonly blogHandle: string;
  private readonly blogTitle: string;
  private readonly apiVersion: string;
  private readonly dryRun: boolean;
  private readonly coverImageUrl: string | null;
  private readonly maxRetries: number;
  private blogId: string | null;
  private readonly posts = new Map<string, StoredPost>();

  constructor(config: ShopifyAdapterConfig) {
    this.shopDomain = normalizeShopDomain(config.shop);
    this.accessToken = config.accessToken;
    this.blogHandle = config.blogHandle;
    this.blogTitle = config.blogTitle ?? DEFAULT_BLOG_TITLE;
    this.blogId = config.blogId ?? null;
    this.apiVersion = config.apiVersion ?? DEFAULT_API_VERSION;
    this.dryRun = config.dryRun ?? false;
    this.coverImageUrl = config.coverImageUrl ?? null;
    this.maxRetries = config.maxRetries ?? DEFAULT_RETRIES;

    if (!this.dryRun && !this.accessToken) {
      throw new Error("ShopifyAdapter: accessToken required unless DRY_RUN=true");
    }
  }

  async ensureBlog(): Promise<string> {
    if (this.blogId) return this.blogId;
    if (this.dryRun) {
      this.blogId = "dry-run-blog";
      console.info(`[dry-run] Would ensure Shopify blog "${this.blogTitle}" (${this.blogHandle})`);
      return this.blogId;
    }

    const blogsData = await this.requestShopify("GET", "/blogs.json");
    const existing = parseBlogs(blogsData).find(
      (blog) => blog.handle === this.blogHandle || blog.title === this.blogTitle
    );
    if (existing) {
      this.blogId = existing.id;
      return existing.id;
    }

    const createdData = await this.requestShopify("POST", "/blogs.json", {
      blog: {
        title: this.blogTitle,
        handle: this.blogHandle,
      },
    });
    const created = parseBlog(createdData);
    this.blogId = created.id;
    return created.id;
  }

  async save(post: BlogPostContent): Promise<string> {
    return this.savePost({
      post,
      language: "en",
      languageGroupId: randomUUID(),
      coverImageUrl: this.coverImageUrl,
      source: "manual",
    });
  }

  async insertTopics(_topics: GeneratedTopic[]): Promise<void> {
    return;
  }

  async getNextTopic(): Promise<BlogTopic | null> {
    return null;
  }

  async markTopicUsed(_id: string): Promise<void> {
    return;
  }

  async countUnusedTopics(): Promise<number> {
    return 0;
  }

  async savePost(input: {
    post: BlogPostContent;
    language: string;
    languageGroupId: string;
    coverImageUrl: string | null;
    coverAlt?: string;
    source: "auto" | "manual";
    needsReview?: boolean;
  }): Promise<string> {
    const coverImageUrl = input.coverImageUrl ?? this.coverImageUrl;
    const blogId = await this.ensureBlog();

    if (this.dryRun) {
      const id = `dry-run-${input.post.slug || randomUUID()}`;
      console.info(
        `[dry-run] Would publish Shopify article "${input.post.title}" to blog ${blogId}`
      );
      console.info(
        `[dry-run] Tags: ${articleTags(input.post.tags, input.needsReview ?? false).join(", ")}; cover: ${coverImageUrl ?? "none"}`
      );
      this.posts.set(id, toStoredPost(id, input, coverImageUrl));
      return id;
    }

    const payload = {
      article: articlePayload(input.post, coverImageUrl, input.needsReview ?? false, input.coverAlt),
    };
    const data = await this.requestShopify(
      "POST",
      `/blogs/${encodeURIComponent(blogId)}/articles.json`,
      payload
    );
    const id = parseArticleId(data);
    this.posts.set(id, toStoredPost(id, input, coverImageUrl));
    return id;
  }

  /**
   * Saves a draft that went through the quality gate. A draft the gate sent to
   * a human is always created hidden and tagged NEEDS_REVIEW_TAG, whatever
   * AUTO_PUBLISH says.
   */
  async saveGatedPost(post: BlogPostContent, needsReview: boolean, cover: ProductImage | null = null): Promise<string> {
    return this.savePost({
      post,
      language: "en",
      languageGroupId: randomUUID(),
      coverImageUrl: cover?.url ?? null,
      ...(cover ? { coverAlt: cover.alt } : {}),
      source: "manual",
      needsReview,
    });
  }

  /**
   * Every article on the blog, hidden drafts included: the gate compares titles
   * against all of them, links may only point at the published ones. A read, so
   * it runs under DRY_RUN too; null only when there is no token to read with.
   */
  async listArticles(): Promise<ArticleSummary[] | null> {
    if (!this.accessToken) return null;
    const blogId = await this.readBlogId();
    if (!blogId) return [];
    const out: ArticleSummary[] = [];
    let sinceId = "0";
    for (;;) {
      const data = await this.requestShopify(
        "GET",
        `/blogs/${encodeURIComponent(blogId)}/articles.json?limit=250&published_status=any&fields=id,title,handle,published_at&since_id=${sinceId}`
      );
      const page = parseArticleList(data);
      out.push(...page.map(({ title, handle, published }) => ({ title, handle, published })));
      const last = page.at(-1);
      if (page.length < 250 || !last) return out;
      sinceId = last.id;
    }
  }

  /** One article with its SEO fields, for re-editing a draft. A read. */
  async fetchArticle(articleId: string): Promise<StoredArticle> {
    const blogId = await this.readBlogId();
    if (!blogId) throw new Error(`No blog "${this.blogHandle}" to read article ${articleId} from`);
    const base = `/blogs/${encodeURIComponent(blogId)}/articles/${encodeURIComponent(articleId)}`;
    const [data, fields] = await Promise.all([
      this.requestShopify("GET", `${base}.json`),
      this.requestShopify("GET", `${base}/metafields.json?namespace=global`),
    ]);
    return parseStoredArticle(data, fields);
  }

  /**
   * Rewrites an article's text and SEO fields and leaves its visibility, cover
   * and tags alone, so a hidden draft stays hidden. The metafields go through
   * metafieldsSet, which updates a field in place where the article already
   * has one and creates it where not.
   */
  async updateArticleText(
    articleId: string,
    text: { title: string; handle: string; bodyHtml: string; metaTitle: string; metaDescription: string }
  ): Promise<void> {
    if (this.dryRun) {
      console.info(`[dry-run] Would update the text of Shopify article ${articleId}`);
      return;
    }
    const blogId = await this.ensureBlog();
    await this.requestShopify("PUT", `/blogs/${encodeURIComponent(blogId)}/articles/${encodeURIComponent(articleId)}.json`, {
      article: { id: articleId, title: text.title, handle: text.handle, body_html: text.bodyHtml },
    });
    const ownerId = `gid://shopify/Article/${articleId}`;
    const field = (key: string, value: string) => ({ ownerId, namespace: "global", key, type: "single_line_text_field", value });
    const data = await this.requestShopify("POST", "/graphql.json", {
      query: `mutation Seo($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { metafields { key } userErrors { field message } } }`,
      variables: { m: [field("title_tag", text.metaTitle.slice(0, 60)), field("description_tag", text.metaDescription.slice(0, 155))] },
    });
    const errors = (data as { data?: { metafieldsSet?: { userErrors?: { message?: string }[] } } }).data?.metafieldsSet?.userErrors ?? [];
    if (errors.length) throw new Error(`Shopify metafieldsSet: ${errors.map((e) => e.message).join("; ")}`);
  }

  /** The blog's id without creating it, so DRY_RUN can read the real blog. */
  private async readBlogId(): Promise<string | null> {
    if (!this.dryRun) return this.ensureBlog();
    if (this.blogId && this.blogId !== "dry-run-blog") return this.blogId;
    const blog = parseBlogs(await this.requestShopify("GET", "/blogs.json")).find(
      (b) => b.handle === this.blogHandle || b.title === this.blogTitle
    );
    return blog?.id ?? null;
  }

  /**
   * Every active product with its stock and gallery, for the blog kit's link
   * checks and the images and product box the engine adds to a draft.
   */
  async fetchActiveProducts(): Promise<Map<string, ProductInfo>> {
    if (!this.accessToken) throw new Error("A Shopify token is needed to read product data");
    const out = new Map<string, ProductInfo>();
    let after: string | null = null;
    for (;;) {
      const data = await this.requestShopify("POST", "/graphql.json", {
        query: `query Active($after: String) { products(first: 100, after: $after, query: "status:active") { pageInfo { hasNextPage endCursor } nodes { handle title status totalInventory tracksInventory featuredImage { url } images(first: 12) { nodes { url altText } } } } }`,
        variables: { after },
      });
      const page = parseActiveProducts(data);
      for (const p of page.products) out.set(p.handle, p);
      if (!page.next) return out;
      after = page.next;
    }
  }

  /**
   * Live title and description of each active product, for demand topics.
   * A read, so it runs under DRY_RUN too whenever a token is available.
   */
  async fetchProductsByHandle(handles: string[]): Promise<ProductSource[]> {
    if (!this.accessToken) throw new Error("A Shopify token is needed to read product data");
    const query = handles.map((h) => `handle:"${h.replace(/"/g, "")}"`).join(" OR ");
    const data = await this.requestShopify("POST", "/graphql.json", {
      query: `query Products($q: String!, $n: Int!) { products(first: $n, query: $q) { nodes { handle title status descriptionHtml } } }`,
      variables: { q: query, n: Math.min(handles.length, 50) },
    });
    return parseProductSources(data);
  }

  async getPostByLanguage(
    languageGroupId: string,
    language: string
  ): Promise<StoredPost | null> {
    return (
      [...this.posts.values()].find(
        (post) => post.language_group_id === languageGroupId && post.language === language
      ) ?? null
    );
  }

  async getPostsInGroup(languageGroupId: string): Promise<StoredPost[]> {
    return [...this.posts.values()].filter(
      (post) => post.language_group_id === languageGroupId
    );
  }

  async updatePostMedia(
    postId: string,
    content: string,
    coverImageUrl: string
  ): Promise<void> {
    const existing = this.posts.get(postId);
    if (existing) {
      this.posts.set(postId, {
        ...existing,
        content,
        cover_image_url: coverImageUrl,
      });
    }

    if (this.dryRun) {
      console.info(`[dry-run] Would update media for Shopify article ${postId}`);
      return;
    }

    const blogId = await this.ensureBlog();
    await this.requestShopify(
      "PUT",
      `/blogs/${encodeURIComponent(blogId)}/articles/${encodeURIComponent(postId)}.json`,
      {
        article: {
          id: postId,
          body_html: content,
          image: { src: coverImageUrl },
        },
      }
    );
  }

  async persistImage(remoteUrl: string): Promise<string> {
    return remoteUrl;
  }

  private async requestShopify(
    method: "GET" | "POST" | "PUT",
    path: string,
    body?: unknown
  ): Promise<unknown> {
    const url = `https://${this.shopDomain}/admin/api/${this.apiVersion}${path}`;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < this.maxRetries; attempt += 1) {
      try {
        const requestInit: RequestInit = {
          method,
          headers: {
            "Content-Type": "application/json",
            "X-Shopify-Access-Token": this.accessToken,
          },
        };
        if (body !== undefined) {
          requestInit.body = JSON.stringify(body);
        }

        const response = await fetch(url, requestInit);
        const text = await response.text();

        if (response.ok) {
          return text ? (JSON.parse(text) as unknown) : {};
        }

        const message = safeShopifyError(text);
        lastError = new Error(`Shopify ${response.status}: ${message}`);
        if (response.status !== 429 && response.status < 500) {
          throw lastError;
        }
        await sleep(retryDelayMs(response, attempt));
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (attempt < this.maxRetries - 1) {
          await sleep(750 * 2 ** attempt);
        }
      }
    }

    throw lastError ?? new Error(`Shopify request failed: ${method} ${path}`);
  }
}

function articlePayload(
  post: BlogPostContent,
  coverImageUrl: string | null,
  needsReview: boolean,
  coverAlt?: string
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    title: post.title,
    ...(post.slug ? { handle: post.slug } : {}),
    // Without this Shopify bylines the article "Shopify API", after the client
    // that created it. That name then rides into the article's JSON-LD author
    // field, so it is a public byline, not just an admin-list detail.
    // The client named the byline on 13 Dec 2026; ARTICLE_AUTHOR overrides it.
    // An empty variable must not blank the byline, so || and not ??.
    author: process.env.ARTICLE_AUTHOR?.trim() || "Seyda Nur Ay Demir",
    body_html: post.content,
    summary_html: post.excerpt,
    tags: articleTags(post.tags, needsReview).join(","),
    // Draft-first by default: generated posts land HIDDEN for human review/editing,
    // then are made visible from the Shopify admin. Set AUTO_PUBLISH=true to publish live.
    // A draft the gate sent to a human never goes live on its own.
    published: !needsReview && process.env.AUTO_PUBLISH === "true",
    metafields: [
      {
        namespace: "global",
        key: "title_tag",
        value: post.meta_title.slice(0, 60),
        type: "single_line_text_field",
      },
      {
        namespace: "global",
        key: "description_tag",
        value: post.meta_description.slice(0, 155),
        type: "single_line_text_field",
      },
    ],
  };

  if (coverImageUrl) {
    payload.image = coverAlt ? { src: coverImageUrl, alt: coverAlt } : { src: coverImageUrl };
  }

  return payload;
}

function toStoredPost(
  id: string,
  input: {
    post: BlogPostContent;
    language: string;
    languageGroupId: string;
    coverImageUrl: string | null;
  },
  coverImageUrl: string | null
): StoredPost {
  return {
    ...input.post,
    id,
    language: input.language,
    language_group_id: input.languageGroupId,
    cover_image_url: coverImageUrl,
    created_at: new Date().toISOString(),
  };
}

function parseBlogs(data: unknown): ShopifyBlog[] {
  if (!isRecord(data) || !Array.isArray(data.blogs)) return [];
  return data.blogs.map(parseBlogRecord).filter((blog): blog is ShopifyBlog => blog !== null);
}

function parseBlog(data: unknown): ShopifyBlog {
  const blog = isRecord(data) ? data.blog : null;
  const parsed = parseBlogRecord(blog);
  if (!parsed) throw new Error("Shopify returned invalid blog response");
  return parsed;
}

function parseBlogRecord(value: unknown): ShopifyBlog | null {
  if (!isRecord(value)) return null;
  const id = stringifyId(value.id);
  const handle = typeof value.handle === "string" ? value.handle : "";
  const title = typeof value.title === "string" ? value.title : "";
  return id ? { id, handle, title } : null;
}

function parseArticleList(data: unknown): (ArticleSummary & { id: string })[] {
  if (!isRecord(data) || !Array.isArray(data.articles)) {
    throw new Error("Shopify returned invalid article list response");
  }
  return data.articles.flatMap((a: unknown) => {
    if (!isRecord(a)) return [];
    const id = stringifyId(a.id);
    if (!id) return [];
    const title = typeof a.title === "string" ? a.title : "";
    const handle = typeof a.handle === "string" ? a.handle : "";
    const published = typeof a.published_at === "string" && a.published_at.length > 0;
    return [{ id, title, handle, published }];
  });
}

export interface ArticleSummary {
  title: string;
  handle: string;
  published: boolean;
}

export interface StoredArticle extends ArticleSummary {
  id: string;
  bodyHtml: string;
  summaryHtml: string;
  tags: string[];
  /** The SEO title and description Shopify shows in search results; "" when unset. */
  metaTitle: string;
  metaDescription: string;
}

function parseStoredArticle(data: unknown, fields: unknown): StoredArticle {
  const a = isRecord(data) && isRecord(data.article) ? data.article : null;
  const id = a ? stringifyId(a.id) : null;
  if (!a || !id) throw new Error("Shopify returned invalid article response");
  const text = (v: unknown): string => (typeof v === "string" ? v : "");
  const list = isRecord(fields) && Array.isArray(fields.metafields) ? fields.metafields : [];
  const meta = (key: string): string => {
    const m = list.find((f: unknown) => isRecord(f) && f.namespace === "global" && f.key === key);
    return isRecord(m) ? text(m.value) : "";
  };
  return {
    id,
    title: text(a.title),
    handle: text(a.handle),
    published: text(a.published_at).length > 0,
    bodyHtml: text(a.body_html),
    summaryHtml: text(a.summary_html),
    tags: text(a.tags).split(",").map((t) => t.trim()).filter(Boolean),
    metaTitle: meta("title_tag"),
    metaDescription: meta("description_tag"),
  };
}

function parseActiveProducts(data: unknown): { products: ProductInfo[]; next: string | null } {
  if (isRecord(data) && Array.isArray(data.errors) && data.errors.length > 0) {
    throw new Error(`Shopify product query failed: ${safeShopifyError(JSON.stringify(data.errors))}`);
  }
  const products = isRecord(data) && isRecord(data.data) && isRecord(data.data.products) ? data.data.products : null;
  if (!products || !Array.isArray(products.nodes)) {
    throw new Error("Shopify returned invalid product list response");
  }
  const info = isRecord(products.pageInfo) ? products.pageInfo : {};
  const next = info.hasNextPage === true && typeof info.endCursor === "string" ? info.endCursor : null;
  return { products: products.nodes.flatMap(parseActiveProduct), next };
}

function parseActiveProduct(p: unknown): ProductInfo[] {
  if (!isRecord(p) || p.status !== "ACTIVE" || typeof p.handle !== "string" || typeof p.title !== "string") return [];
  const tracked = p.tracksInventory === true;
  const stock = typeof p.totalInventory === "number" ? p.totalInventory : 0;
  const featured = isRecord(p.featuredImage) && typeof p.featuredImage.url === "string" ? p.featuredImage.url : null;
  const nodes = isRecord(p.images) && Array.isArray(p.images.nodes) ? p.images.nodes : [];
  const images = nodes.flatMap((i: unknown) =>
    isRecord(i) && typeof i.url === "string" ? [{ url: i.url, alt: typeof i.altText === "string" ? i.altText.trim() : "" }] : []
  );
  return [{ handle: p.handle, title: p.title, inStock: !tracked || stock > 0, featuredImage: featured, images }];
}

/** GraphQL answers 200 with an errors array, so check it before the data. */
function parseProductSources(data: unknown): ProductSource[] {
  if (isRecord(data) && Array.isArray(data.errors) && data.errors.length > 0) {
    throw new Error(`Shopify product query failed: ${safeShopifyError(JSON.stringify(data.errors))}`);
  }
  const products = isRecord(data) && isRecord(data.data) && isRecord(data.data.products) ? data.data.products : null;
  if (!products || !Array.isArray(products.nodes)) {
    throw new Error("Shopify returned invalid product list response");
  }
  return products.nodes.flatMap((p: unknown) => {
    if (!isRecord(p) || p.status !== "ACTIVE") return [];
    if (typeof p.handle !== "string" || typeof p.title !== "string" || typeof p.descriptionHtml !== "string") return [];
    return [{ handle: p.handle, title: p.title, descriptionHtml: p.descriptionHtml }];
  });
}

function parseArticleId(data: unknown): string {
  if (!isRecord(data) || !isRecord(data.article)) {
    throw new Error("Shopify returned invalid article response");
  }
  const id = stringifyId(data.article.id);
  if (!id) throw new Error("Shopify article response missing id");
  return id;
}

function stringifyId(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

function normalizeShopDomain(shop: string): string {
  const trimmed = shop.trim().replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (!trimmed) throw new Error("SHOPIFY_SHOP is required");
  return trimmed.includes(".") ? trimmed : `${trimmed}.myshopify.com`;
}

/**
 * Every article this engine writes is AI-assisted, so it always carries the
 * "ai-assisted" tag. The theme reads that tag to show the disclosure line under
 * the article and keeps it out of the topic eyebrow and pills.
 */
const AI_ASSISTED_TAG = "ai-assisted";

/**
 * Marks a draft the quality gate could not pass. Filter by it in Admin; the
 * failures are in the run log. The theme keeps it out of the eyebrow and pills
 * too, in case a draft is published with the tag still on.
 */
export const NEEDS_REVIEW_TAG = "needs-review";

export function articleTags(tags: string[], needsReview = false): string[] {
  const cleaned = tags
    .map(cleanTag)
    .filter(Boolean)
    .filter((t) => t.toLowerCase() !== NEEDS_REVIEW_TAG);
  const flagged = cleaned.some((t) => t.toLowerCase() === AI_ASSISTED_TAG);
  const withAi = flagged ? cleaned : [...cleaned, AI_ASSISTED_TAG];
  return needsReview ? [...withAi, NEEDS_REVIEW_TAG] : withAi;
}

function cleanTag(tag: string): string {
  return tag.replace(/,/g, " ").replace(/\s+/g, " ").trim();
}

function safeShopifyError(text: string): string {
  if (!text) return "empty error response";
  try {
    const parsed = JSON.parse(text) as unknown;
    if (isRecord(parsed) && typeof parsed.errors === "string") {
      return parsed.errors.slice(0, 500);
    }
    if (isRecord(parsed) && isRecord(parsed.errors)) {
      return JSON.stringify(parsed.errors).slice(0, 500);
    }
  } catch {
    return text.slice(0, 500);
  }
  return text.slice(0, 500);
}

function retryDelayMs(response: Response, attempt: number): number {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter) {
    const seconds = Number.parseInt(retryAfter, 10);
    if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
  }
  return 1000 * 2 ** attempt;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface ShopifyBlog {
  id: string;
  handle: string;
  title: string;
}
