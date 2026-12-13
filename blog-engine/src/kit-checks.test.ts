import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { BlogPostContent } from "blog-automation";
import { decorate, productBox } from "./decorate.js";
import { articleSlug, checkKit, kitTags, metaTitle, normalizePost, type KitContext, type ProductInfo } from "./kit-checks.js";
import { planDemandTopics, storeLinkBrief, topicOverlap } from "./store-context.js";
import type { DemandTopic } from "./topics.js";

const CDN = "https://cdn.shopify.com/s/files/1/0001/files";

function product(handle: string, over: Partial<ProductInfo> = {}): ProductInfo {
  return {
    handle,
    title: handle.replace(/-/g, " ").replace(/^incia\b/, "INCIA"),
    inStock: true,
    featuredImage: `${CDN}/${handle}-main.jpg?v=1`,
    images: [
      { url: `${CDN}/${handle}-main.jpg?v=1`, alt: "" },
      { url: `${CDN}/bf3c53_${handle}_mv2.jpg?v=1`, alt: "" },
    ],
    ...over,
  };
}

const PRODUCTS = new Map<string, ProductInfo>([
  ["incia-natural-deodorant-for-sensitive-skin", product("incia-natural-deodorant-for-sensitive-skin")],
  ["incia-kids-lip-balm-orange", product("incia-kids-lip-balm-orange")],
  ["incia-kids-lip-balm-lemon", product("incia-kids-lip-balm-lemon", { inStock: false })],
  [
    "baby-bath-time-set",
    product("baby-bath-time-set", {
      images: [
        { url: `${CDN}/baby-bath-time-set-1.jpg?v=1`, alt: "" },
        { url: `${CDN}/baby-bath-time-set-2-whats-in.jpg?v=1`, alt: "What is in the set" },
        { url: `${CDN}/baby-bath-time-set-5-lifestyle.jpg?v=1`, alt: "" },
      ],
    }),
  ],
]);
const CTX: KitContext = { products: PRODUCTS, articles: new Set(["natural-aluminium-free-deodorant-a-uk-guide", "sun-cream-guide"]) };

const filler = (n: number): string =>
  Array.from({ length: n }, (_, i) => `<p>Underarm skin is thin and folds, so friction and warmth build up during the day. Shaving adds tiny nicks that sting. Paragraph ${i + 1} keeps the advice general.</p>`).join("\n");

function article(body: string, over: Partial<BlogPostContent> = {}): BlogPostContent {
  return {
    title: "Deodorant for sensitive skin: a calm routine after shaving",
    slug: "deodorant-sensitive-skin-routine",
    excerpt: "How to look after underarm skin that reacts.",
    content: body,
    meta_title: "Deodorant for sensitive skin | INature UK",
    meta_description:
      "Why underarm skin reacts after shaving, what to look for in a deodorant for sensitive skin, and a simple routine that keeps the area calm through the day.",
    tags: ["Sensitive skin", "Natural deodorant"],
    ...over,
  };
}

const FAQ = `<h2>Frequently asked questions</h2>
<h3>Can I apply deodorant straight after shaving?</h3><p>Wait a few minutes.</p>
<h3>Why does my deodorant sting?</h3><p>Freshly shaved skin is more reactive.</p>
<h3>How often should I reapply?</h3><p>Once in the morning is usually enough.</p>`;

const GOOD = [
  "<p>Many people notice their underarms sting after shaving. The skin there is thin. It folds and rubs all day.</p>",
  filler(16),
  "<h2>Choosing a gentle deodorant</h2>",
  '<p>Look for a short ingredient list. The <a href="/products/incia-natural-deodorant-for-sensitive-skin">deodorant for sensitive skin</a> uses aloe vera. Apply it to dry skin.</p>',
  filler(16),
  '<p>For the wider picture, read <a href="/blogs/news/natural-aluminium-free-deodorant-a-uk-guide">our guide to natural deodorant</a>. It covers how switching feels.</p>',
  FAQ,
  "<p>Stop using any product that irritates your skin.</p>",
].join("\n");

const rules = (post: BlogPostContent, ctx: KitContext = CTX): string[] => checkKit(post, ctx).map((f) => f.rule);

describe("normalizePost", () => {
  test("meta title gets one brand suffix and stays within 60 characters", () => {
    assert.equal(metaTitle("Deodorant for sensitive skin - INature"), "Deodorant for sensitive skin | INature UK");
    const long = metaTitle("A very long meta title about sensitive skin deodorants and shaving routines");
    assert.ok(long.length <= 60, long);
    assert.ok(long.endsWith(" | INature UK"));
  });

  test("slug drops years and months and keeps 3 to 6 words", () => {
    assert.equal(articleSlug("winter-lip-care-guide-december-2026", "x"), "winter-lip-care-guide");
    assert.equal(articleSlug("the-complete-guide-to-a-gentle-deodorant-for-your-sensitive-skin", "x"), "complete-guide-gentle-deodorant-sensitive-skin");
    assert.equal(articleSlug("guide", "Sun care for babies in the UK"), "sun-care-babies-uk");
  });

  test("tags map onto the kit list, deduplicated, at most four", () => {
    assert.deepEqual(kitTags(["sensitive skin", "Halal", "Sensitive Skin", "baby care", "Sun care", "Hair care", "Ingredients"]), [
      "Sensitive skin",
      "Baby care",
      "Sun care",
      "Hair care",
    ]);
  });

  test("missing or mistyped writer fields read as empty instead of crashing", () => {
    const broken = { title: "Baby shampoo guide", content: "<p>Body.</p>", tags: undefined, excerpt: 3 } as unknown as BlogPostContent;
    const out = normalizePost(broken);
    assert.deepEqual(out.tags, []);
    assert.equal(out.excerpt, "");
    assert.equal(out.meta_title, "Baby shampoo guide | INature UK");
    assert.deepEqual(normalizePost({ ...broken, tags: "Baby care, Sensitive skin" } as unknown as BlogPostContent).tags.length, 2);
    assert.ok(rules(out).includes("kit:tags"), "the kit check asks for tags");
  });

  test("content loses the h1, writer images and absolute store links", () => {
    const out = normalizePost(
      article('<h1>Title</h1>\n<p>Text <a href="https://www.inatureltd.co.uk/products/x">x</a></p>\n<p><img src="https://example.com/a.jpg" alt=""></p>\n<p>End</p>')
    );
    assert.equal(out.content, '<p>Text <a href="/products/x">x</a></p>\n<p>End</p>');
  });

  test("a third article link and a repeated product link keep their words, not the link", () => {
    const out = normalizePost(
      article(
        '<p><a href="/blogs/news/a">one</a>, <a href="/blogs/news/b">two</a>, <a href="/blogs/news/a">one again</a> and <a href="/blogs/news/c">three</a>.</p>\n' +
          '<p><a href="/products/x">x</a> then <a href="/products/x?variant=1">x again</a> and <a href="/products/y">y</a>.</p>'
      )
    );
    assert.equal(
      out.content,
      '<p><a href="/blogs/news/a">one</a>, <a href="/blogs/news/b">two</a>, one again and three.</p>\n' +
        '<p><a href="/products/x">x</a> then x again and <a href="/products/y">y</a>.</p>'
    );
  });
});

describe("checkKit", () => {
  test("an article that follows the kit passes", () => {
    assert.deepEqual(rules(article(GOOD)), []);
  });

  test("field lengths, tags and FAQ are enforced", () => {
    const got = rules(article(GOOD.replace(FAQ, ""), { title: "Too short", meta_description: "Short.", tags: ["Sun care"] }));
    for (const r of ["kit:title-length", "kit:meta-description-length", "kit:tags", "kit:faq-missing"]) assert.ok(got.includes(r), `${r} in ${got}`);
  });

  test("the brand rules reach the excerpt and meta fields, not just the body", () => {
    const got = checkKit(
      article(GOOD, {
        excerpt: "A clinically proven routine for underarms.",
        meta_title: "Safe deodorant for sensitive skin | INature UK",
      }),
      CTX
    );
    const excerpt = got.find((f) => f.rule === "medical:clinically-proven");
    assert.ok(excerpt, `clinically proven in ${got.map((f) => f.rule)}`);
    assert.match(excerpt.detail, /\(in the excerpt\)$/);
    assert.ok(got.some((f) => f.rule === "claim:safe" && f.detail.endsWith("(in the meta title)")));
  });

  test("a short field is not held to the body's whole-draft rules", () => {
    // A baby excerpt would fail "needs the GP sentence" if the body rules applied whole.
    assert.deepEqual(rules(article(GOOD, { excerpt: "How to care for a baby's skin after bath time." })), []);
  });

  test("a FAQ with two questions fails", () => {
    const two = FAQ.replace(/<h3>How often[\s\S]*$/, "");
    assert.ok(rules(article(GOOD.replace(FAQ, two))).includes("kit:faq-count"));
  });

  test("out-of-stock, unknown and repeated products fail", () => {
    const body = GOOD.replace(
      "Apply it to dry skin.",
      'Children can use the <a href="/products/incia-kids-lip-balm-lemon">lemon balm</a>. Try <a href="/products/made-up-product">this</a> too. Again the <a href="/products/incia-natural-deodorant-for-sensitive-skin">deodorant</a>.'
    );
    const got = rules(article(body));
    for (const r of ["kit:out-of-stock", "kit:unknown-product", "kit:duplicate-product-link", "kit:consecutive-links"]) assert.ok(got.includes(r), `${r} in ${got}`);
  });

  test("sale, external and unpublished links fail", () => {
    const body = GOOD.replace(
      "It covers how switching feels.",
      'It covers how switching feels. Nothing else to add here.</p><p>See the <a href="/collections/sale">sale</a>. Plain words in between. Read <a href="https://example.com/x">elsewhere</a>. More words here. And <a href="/blogs/news/hidden-draft">this draft</a>.'
    );
    const got = rules(article(body));
    for (const r of ["kit:sale-collection", "kit:external-link", "kit:unknown-article"]) assert.ok(got.includes(r), `${r} in ${got}`);
  });

  test("the deodorant guide needs its own anchor", () => {
    const body = GOOD.replace("our guide to natural deodorant", "our aluminium-free deodorant guide");
    assert.ok(rules(article(body)).includes("kit:deodorant-anchor"));
  });

  test("a link or product name at the very start fails", () => {
    const body = GOOD.replace(
      "<p>Many people notice their underarms sting after shaving.",
      '<p>INCIA deodorant helps. Many people notice <a href="/collections/natural-deodorants">their underarms</a> sting after shaving.'
    );
    const got = rules(article(body));
    assert.ok(got.includes("kit:link-in-first-paragraph"), String(got));
    assert.ok(got.includes("kit:product-in-first-sentence"), String(got));
  });

  test("no product or article link fails", () => {
    const body = GOOD.replace(/<a href="[^"]+">([^<]+)<\/a>/g, "$1");
    const got = rules(article(body));
    assert.ok(got.includes("kit:no-product-link"));
    assert.ok(got.includes("kit:no-article-link"));
  });

  test("store checks are skipped when the store could not be read", () => {
    const body = GOOD.replace("/products/incia-natural-deodorant-for-sensitive-skin", "/products/incia-kids-lip-balm-lemon");
    assert.deepEqual(rules(article(body), { products: null, articles: null }), []);
  });
});

describe("decorate", () => {
  test("a single product gets an in-text image before its paragraph and a box before the next H2", () => {
    const out = decorate(GOOD, PRODUCTS);
    assert.equal(out.featured, "incia-natural-deodorant-for-sensitive-skin");
    const img = out.content.indexOf('<p><img src="https://cdn.shopify.com/s/files/1/0001/files/incia-natural-deodorant-for-sensitive-skin-main.jpg?v=1&amp;width=1200"');
    const link = out.content.indexOf('<p>Look for a short ingredient list.');
    const box = out.content.indexOf("border:1px solid #E6DED1");
    const nextH2 = out.content.indexOf("<h2>Frequently asked questions</h2>");
    assert.ok(img > 0 && img < link, "image right before the linking paragraph");
    assert.ok(box > link && box < nextH2, "box closes the product's section");
    assert.ok(out.cover);
    assert.notEqual(out.cover.url, `${CDN}/incia-natural-deodorant-for-sensitive-skin-main.jpg?v=1`, "cover differs from the in-text image");
    assert.deepEqual(out.problems, [], "cover, image, box and store wording all present and clean");
  });

  test("a product link with a variant or an anchor still gets the image and box", () => {
    for (const href of ["/products/incia-kids-lip-balm-orange?variant=123", "/products/incia-kids-lip-balm-orange#how-to-use"]) {
      const out = decorate(`<p>Intro.</p>\n<p>Try the <a href="${href}">orange balm</a>.</p>\n<h2>Next</h2>`, PRODUCTS);
      assert.equal(out.featured, "incia-kids-lip-balm-orange", href);
      assert.match(out.content, /border:1px solid #E6DED1/, href);
    }
  });

  test("a missing in-text image or cover is a problem, not just a note", () => {
    const single = new Map([["solo", product("solo", { images: [{ url: `${CDN}/solo-main.jpg?v=1`, alt: "" }] })]]);
    const out = decorate('<p>Intro.</p>\n<p>Use <a href="/products/solo">solo</a>.</p>', single);
    assert.equal(out.problems.length, 1);
    assert.match(out.problems[0] ?? "", /no in-text image/);
  });

  test("store wording that breaks a brand rule is a problem", () => {
    const loud = new Map([["loud", product("loud", { title: "Clinically proven calming balm" })]]);
    const out = decorate('<p>Intro.</p>\n<p>Use <a href="/products/loud">it</a>.</p>', loud);
    assert.ok(out.problems.some((p) => p.includes("medical:clinically-proven")), out.problems.join("; "));
  });

  test("a set shows what is inside in the text and its lifestyle shot as cover", () => {
    const body = '<p>Intro.</p>\n<h2>Bath time</h2>\n<ul><li>Use the <a href="/products/baby-bath-time-set">bath time set</a>.</li></ul>\n<p>More.</p>';
    const out = decorate(body, PRODUCTS);
    assert.match(out.content, /<p><img src="[^"]*whats-in\.jpg\?v=1&amp;width=1200" alt="What is in the set" loading="lazy"><\/p>\n<ul>/);
    assert.equal(out.cover?.url, `${CDN}/baby-bath-time-set-5-lifestyle.jpg?v=1`);
  });

  test("no in-stock product means no image, box or cover", () => {
    const out = decorate('<p>Try the <a href="/products/incia-kids-lip-balm-lemon">balm</a>.</p>', PRODUCTS);
    assert.equal(out.cover, null);
    assert.equal(out.content, '<p>Try the <a href="/products/incia-kids-lip-balm-lemon">balm</a>.</p>');
    assert.equal(out.problems.length, 1);
  });

  test("the box carries the catalogue line and no price", () => {
    const box = productBox(product("incia-natural-deodorant-for-sensitive-skin"));
    assert.match(box, /COSMOS Organic certified deodorant/);
    assert.match(box, /&amp;width=360/);
    assert.doesNotMatch(box, /£/);
  });
});

describe("store context", () => {
  const topic = (id: string, keyword: string, products: string[]): DemandTopic => ({
    id,
    keyword,
    title: keyword,
    angle: "",
    products,
    evidence: "",
  });

  test("overlap reads the title and the handle, and needs the query's head noun", () => {
    const chapped = { title: "Chapped Lips in Winter: Causes, Remedies and Gentle Care", handle: "chapped-lips-remedies-lip-balm" };
    const routine = {
      title: "Creating a Gentle & Natural Family Skincare Routine (Even for Sensitive Skin)",
      handle: "creating-a-gentle-natural-family-skincare-routine-even-for-sensitive-skin",
    };
    const guide = { title: "Natural Deodorant Without Synthetic Aluminium: A UK Guide", handle: "natural-aluminium-free-deodorant-a-uk-guide" };
    assert.ok(topicOverlap("lip balm for kids", chapped) >= 0.6, "balm is only in the handle");
    assert.equal(topicOverlap("deodorant for sensitive skin", routine), 0, "no deodorant in it");
    assert.ok(topicOverlap("deodorant for sensitive skin", guide) < 0.6);
    assert.equal(topicOverlap("stretch mark cream", { title: "Best Nipple Cream for Breastfeeding", handle: "nipple-cream" }), 1 / 3);
  });

  test("topics the blog covers or with nothing in stock are skipped; out-of-stock products are dropped", () => {
    const plan = planDemandTopics(
      [
        topic("balm", "lip balm for kids", ["incia-kids-lip-balm-orange"]),
        topic("lemon", "lemon lip care", ["incia-kids-lip-balm-lemon"]),
        topic("deo", "deodorant for sensitive skin", ["incia-natural-deodorant-for-sensitive-skin", "incia-kids-lip-balm-lemon"]),
      ],
      [{ title: "Lip balm for kids in winter", handle: "kids-lip-balm", published: true }],
      PRODUCTS
    );
    assert.deepEqual(plan.skipped.map((s) => s.id), ["balm", "lemon"]);
    assert.deepEqual(plan.ready.map((t) => t.products), [["incia-natural-deodorant-for-sensitive-skin"]]);
  });

  test("the link brief lists published articles only and names unavailable products", () => {
    const brief = storeLinkBrief(
      [
        { title: "Natural deodorant guide", handle: "natural-aluminium-free-deodorant-a-uk-guide", published: true },
        { title: "Hidden draft", handle: "hidden-draft", published: false },
      ],
      PRODUCTS
    );
    assert.match(brief, /\/blogs\/news\/natural-aluminium-free-deodorant-a-uk-guide \(anchor exactly: "our guide to natural deodorant"\)/);
    assert.doesNotMatch(brief, /hidden-draft/);
    assert.match(brief, /never link or recommend: [^\n]*\/products\/incia-kids-lip-balm-lemon/);
  });
});
