// Images and the product box (kit section 4). The writer never places images:
// after the gate, the featured product's own Shopify gallery supplies a cover,
// an in-text image just before the first product link, and the product box at
// the end of that section. Cover and in-text image are always different files.

import { entryForHandle } from "./catalogue.js";
import { checkFieldRules } from "./gate/rules.js";
import type { ProductImage, ProductInfo } from "./kit-checks.js";

export interface Decorated {
  content: string;
  cover: ProductImage | null;
  /** The product the image and box show; null when no in-stock product is linked. */
  featured: string | null;
  /** Things a reviewer should know, for the run log. */
  notes: string[];
  /**
   * Why the draft cannot go out as it is: the kit wants a cover, an in-text
   * product image and a product box on every article, and the store's own
   * wording in them to keep the brand rules. Any entry tags it needs-review.
   */
  problems: string[];
}

// The kit check accepts ?variant= and #anchor links, so the image step must too.
const PRODUCT_HREF = /href\s*=\s*["']\/products\/([a-z0-9-]+)\/?(?:[?#][^"']*)?["']/gi;

export function decorate(content: string, products: Map<string, ProductInfo>): Decorated {
  const linked = [...content.matchAll(PRODUCT_HREF)].map((m) => ({ handle: (m[1] ?? "").toLowerCase(), at: m.index ?? 0 }));
  const first = linked.find((l) => products.get(l.handle)?.inStock);
  const product = first ? products.get(first.handle) : undefined;
  if (!first || !product) {
    return {
      content,
      cover: null,
      featured: null,
      notes: [],
      problems: ["No in-stock product is linked, so the draft has no cover, image or product box."],
    };
  }

  const others = [...new Set(linked.map((l) => l.handle))]
    .filter((h) => h !== product.handle)
    .map((h) => products.get(h))
    .filter((p): p is ProductInfo => p !== undefined);
  const inline = inlineImage(product);
  const cover = pickCover(product, others, inline?.url ?? null);
  const notes = ["Check the cover: it is picked from the product gallery by file name."];
  const inText = inline && inline.url !== cover?.url ? inline : null;
  const problems: string[] = [];
  if (!inText) problems.push("The product has no second image, so the article body has no in-text image; a new photo is needed.");
  if (!cover) problems.push("No product image found for the cover.");
  problems.push(...storeWording(product, [inText?.alt, cover?.alt]));

  // The box goes in first because it sits later in the string than the image.
  const next = content.slice(first.at).search(/<h2\b/i);
  const boxAt = next < 0 ? content.length : first.at + next;
  let html = `${content.slice(0, boxAt).trimEnd()}\n${productBox(product)}\n${content.slice(boxAt)}`;
  if (inText) {
    const at = blockStart(html, first.at);
    html = `${html.slice(0, at)}<p><img src="${withWidth(inText.url, 1200)}" alt="${escapeAttr(inText.alt)}" loading="lazy"></p>\n${html.slice(at)}`;
  }
  return { content: html, cover, featured: product.handle, notes, problems };
}

/**
 * The product title, blurb and alt texts go into the article unseen by the gate.
 * The blurb sits under the title in the box, so it is read with the title: a
 * line like "A COSMOS Organic certified deodorant" names its product there.
 */
function storeWording(product: ProductInfo, alts: (string | undefined)[]): string[] {
  const blurb = entryForHandle(product.handle)?.blurb;
  const box = blurb ? `${product.title}: ${blurb}` : product.title;
  const texts = [box, ...alts].filter((t): t is string => Boolean(t));
  return [...new Set(texts)].flatMap((text) =>
    checkFieldRules(text).map((f) => `Store wording in the image or product box breaks ${f.rule}: ${f.detail} [${f.text}]`)
  );
}

/** Sets show what is inside; a single product shows its main image. */
function inlineImage(product: ProductInfo): ProductImage | null {
  if (entryForHandle(product.handle)?.set) {
    const shot = product.images.find((i) => /whats-in/i.test(i.url)) ?? product.images.find((i) => /lineup/i.test(i.url));
    if (shot) return { url: shot.url, alt: shot.alt || product.title };
  }
  const url = product.featuredImage ?? product.images[0]?.url;
  return url ? { url, alt: product.title } : null;
}

/** A lifestyle shot of a linked product, else the featured product's last other photo. */
function pickCover(product: ProductInfo, others: ProductInfo[], inline: string | null): ProductImage | null {
  for (const p of [product, ...others]) {
    const shot = p.images.find((i) => i.url !== inline && /lifestyle/i.test(`${i.url} ${i.alt}`));
    if (shot) return { url: shot.url, alt: shot.alt || p.title };
  }
  const last = [...product.images].reverse().find((i) => i.url !== inline);
  if (last) return { url: last.url, alt: last.alt || product.title };
  for (const p of others) {
    const url = p.featuredImage ?? p.images[0]?.url;
    if (url && url !== inline) return { url, alt: p.title };
  }
  return inline ? { url: inline, alt: product.title } : null;
}

/** Start of the top-level block holding the link: the outermost open list, else the last block tag. */
function blockStart(html: string, at: number): number {
  const before = html.slice(0, at);
  let depth = 0;
  let outer = -1;
  for (const m of before.matchAll(/<(\/?)(?:ul|ol)\b[^>]*>/gi)) {
    if (m[1]) {
      depth = Math.max(0, depth - 1);
      if (depth === 0) outer = -1;
    } else {
      if (depth === 0) outer = m.index ?? 0;
      depth++;
    }
  }
  if (depth > 0 && outer >= 0) return outer;
  let last = 0;
  for (const m of before.matchAll(/<(?:p|h[2-6]|blockquote|table)\b/gi)) last = m.index ?? 0;
  return last;
}

export function productBox(product: ProductInfo): string {
  const href = `/products/${product.handle}`;
  const title = escapeAttr(product.title);
  const image = product.featuredImage ?? product.images[0]?.url ?? null;
  const blurb = entryForHandle(product.handle)?.blurb;
  return [
    '<div style="display:flex;flex-wrap:wrap;gap:20px;align-items:center;border:1px solid #E6DED1;background:#FFFFFF;padding:20px;margin:32px 0;">',
    image
      ? `<a href="${href}" style="flex:0 0 120px;"><img src="${withWidth(image, 360)}" alt="${title}" width="120" style="width:120px;height:auto;display:block;"></a>`
      : "",
    '<div style="flex:1 1 240px;min-width:220px;">',
    `<a href="${href}" style="display:block;font-weight:700;font-size:17px;line-height:1.3;color:#2A2D2A;text-decoration:none;margin:0 0 8px;">${title}</a>`,
    blurb ? `<p style="margin:0 0 14px;font-size:14px;color:#5C625B;">${escapeAttr(blurb)}</p>` : "",
    `<a href="${href}" style="display:inline-block;background:#527455;color:#FFFFFF;text-decoration:none;font-weight:700;font-size:15px;padding:11px 22px;">View product</a>`,
    "</div>",
    "</div>",
  ]
    .filter(Boolean)
    .join("\n");
}

function withWidth(url: string, width: number): string {
  const safe = escapeAttr(url);
  return `${safe}${url.includes("?") ? "&amp;" : "?"}width=${width}`;
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
