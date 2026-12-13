import "dotenv/config";
import { BlogGenerator } from "blog-automation";
import { failureSummary, writeWithGate } from "./gated-write.js";
import { PERMANENT_SYSTEM_PROMPT, buildTopicOverride } from "./prompt.js";
import {
  markProcessed,
  saveProcessedLedger,
  scrapeNewHemnaturePosts,
  type ScrapedPost,
  type ScrapeOptions,
} from "./scraper.js";
import { ShopifyAdapter } from "./shopify-adapter.js";
import { resolveShopifyToken } from "./shopify-token.js";
import {
  buildDemandBrief,
  demandPost,
  interleave,
  loadDemandTopics,
  pendingDemandTopics,
  type DemandTopic,
} from "./topics.js";
import { setTimeout as sleep } from "node:timers/promises";

const DEFAULT_BATCH = 2;
const DEFAULT_MIN_WORDS = 900;
const DEFAULT_PUBLISH_DELAY_MS = 1_250;

async function main(): Promise<void> {
  // Pausing through railway.json would take a deploy, and a service without a
  // cron schedule runs its start command on every deploy. A variable is safer.
  if (readBooleanEnv("BLOG_CRON_PAUSED", false)) {
    console.info("[blog-engine] Paused (BLOG_CRON_PAUSED=true); nothing scraped or written.");
    return;
  }

  const dryRun = readBooleanEnv("DRY_RUN", false);
  const batch = readPositiveIntegerEnv("BATCH", DEFAULT_BATCH);
  const ledgerPath = readEnv("PROCESSED_LEDGER_PATH");
  const blogUrl = readEnv("SOURCE_BLOG_URL");
  const sitemapUrl = readEnv("SOURCE_SITEMAP_URL");

  const scrapeOptions: ScrapeOptions = {
    limit: batch,
  };
  if (blogUrl) scrapeOptions.blogUrl = blogUrl;
  if (sitemapUrl) scrapeOptions.sitemapUrl = sitemapUrl;
  if (ledgerPath) scrapeOptions.ledgerPath = ledgerPath;

  const scrapeResult = await scrapeNewHemnaturePosts(scrapeOptions);

  console.info(
    `[blog-engine] Discovered ${scrapeResult.discoveredCount}; skipped ${scrapeResult.skippedProcessedCount}; queued ${scrapeResult.posts.length}`
  );

  // Search-demand topics and Hemnature posts take turns, so a run of new
  // source posts cannot push the demand queue back, and the other way round.
  const pendingTopics = pendingDemandTopics(loadDemandTopics(), scrapeResult.ledger);
  const queue = interleave<QueueItem>(
    pendingTopics.map((topic) => ({ kind: "topic", topic })),
    scrapeResult.posts.map((post) => ({ kind: "source", post })),
    batch
  );
  console.info(
    `[blog-engine] Demand topics pending ${pendingTopics.length}; this run writes ${queue.length} article(s)`
  );

  if (queue.length === 0) {
    return;
  }

  const openrouterKey = readEnv("OPENROUTER_API_KEY");
  if (!openrouterKey) {
    if (dryRun) {
      for (const item of queue) {
        console.info(`[dry-run] Would write "${itemLabel(item)}" as a hidden Shopify draft`);
      }
      console.info("[dry-run] OPENROUTER_API_KEY missing; generation skipped without publishing.");
      return;
    }
    throw new Error("OPENROUTER_API_KEY is required");
  }

  const shopifyShop = readEnv("SHOPIFY_SHOP") ?? "inature-uk";
  // Static SHOPIFY_ADMIN_TOKEN if set, else a fresh client_credentials token from
  // SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET (client_credentials tokens are ~24h, so the
  // weekly cron mints a new one each run). Null (mock) only matters under DRY_RUN.
  const shopifyToken = (await resolveShopifyToken(shopifyShop)) ?? "";
  const shopifyBlogHandle = readEnv("SHOPIFY_BLOG_HANDLE") ?? "news";
  const shopifyBlogId = readEnv("SHOPIFY_BLOG_ID");
  // Keep this pointing at a model OpenRouter still serves. The previous default,
  // anthropic/claude-3.5-sonnet, has been retired from their catalogue, so an
  // unset OPENROUTER_MODEL would have failed every run.
  const openrouterModel = readEnv("OPENROUTER_MODEL") ?? "anthropic/claude-sonnet-5";
  const falKey = readEnv("FAL_KEY") ?? "not-used-with-images-disabled";
  const minWords = readPositiveIntegerEnv("MIN_WORDS", DEFAULT_MIN_WORDS);
  const publishDelayMs = readPositiveIntegerEnv(
    "PUBLISH_DELAY_MS",
    DEFAULT_PUBLISH_DELAY_MS
  );
  const useSourceCover = readBooleanEnv("USE_SOURCE_COVER", false);

  if (!dryRun && !shopifyToken) {
    throw new Error(
      "A Shopify token is required unless DRY_RUN=true: set SHOPIFY_ADMIN_TOKEN, or SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET"
    );
  }

  let ledger = scrapeResult.ledger;
  let failures = 0;
  // Read once per run, then grown with each article this run creates, so two
  // source posts on the same topic in one batch are caught too.
  let existingTitles: string[] | null | undefined;

  for (const item of queue) {
    try {
      console.info(`[blog-engine] Generating UK article for "${itemLabel(item)}"`);
      const shopifyConfig: ConstructorParameters<typeof ShopifyAdapter>[0] = {
        shop: shopifyShop,
        accessToken: shopifyToken,
        blogHandle: shopifyBlogHandle,
        dryRun,
        // Cover image is an editorial step: the reviewer attaches a real INCIA product/brand
        // photo in the Shopify admin before publishing the draft (no AI images, and we do not
        // hotlink the Hemnature source image). Set USE_SOURCE_COVER=true to seed the draft with
        // the source image as a placeholder instead.
        coverImageUrl: useSourceCover && item.kind === "source" ? item.post.cover_image_url : null,
      };
      if (shopifyBlogId) shopifyConfig.blogId = shopifyBlogId;

      const storage = new ShopifyAdapter(shopifyConfig);
      const { post, brief } = await draftInput(item, storage);
      const generator = new BlogGenerator({
        openrouterKey,
        falKey,
        permanentPrompt: PERMANENT_SYSTEM_PROMPT,
        storage,
        topicCategories: ["INCIA Naturals", "natural skincare", "family skincare"],
        imageDomainHint: "natural skincare products for UK families",
        imageCount: 0,
        minWords,
        sourceLanguage: "en",
        llm: {
          defaultModel: openrouterModel,
          referer: "https://inatureltd.co.uk",
          appTitle: "INature Blog Engine",
          maxRetries: 2,
        },
      });

      if (existingTitles === undefined) existingTitles = await storage.listArticleTitles();

      // Up to four model calls per post: write, list claims, and once more each
      // if the first draft fails the gate.
      const drafted = await writeWithGate(
        {
          write: (topicOverride) =>
            generator.content.generate({
              title_en: topicOverride,
              category: "Custom",
              subcategory: null,
              outline: null,
            }),
          llm: generator.llm,
        },
        { topicOverride: brief, sourceHtml: post.html_tr, existing: existingTitles }
      );

      const needsReview = drafted.gate.verdict !== "PASS";
      console.info(
        `[blog-engine] Gate ${drafted.gate.verdict} after ${drafted.attempts} attempt(s) for "${drafted.post.title}"`
      );
      if (needsReview) {
        console.warn(`[blog-engine] Needs review: ${failureSummary(drafted.gate)}`);
      }
      for (const warning of drafted.gate.warnings) console.warn(`[blog-engine] Gate warning: ${warning}`);

      const articleId = await storage.saveGatedPost(drafted.post, needsReview);
      if (existingTitles) existingTitles = [...existingTitles, drafted.post.title];

      // A HUMAN draft is marked processed too: it exists in Shopify, hidden and
      // tagged, and rewriting it every week would only spend the client's credit.
      if (dryRun) {
        console.info(
          `[dry-run] Would mark processed after Shopify article ${articleId}; ledger unchanged`
        );
      } else {
        ledger = markProcessed(ledger, post, articleId);
        await saveProcessedLedger(ledger, ledgerPath);
        console.info(
          `[blog-engine] Created ${needsReview ? "needs-review" : "gate-passed"} Shopify article ${articleId}`
        );
      }

      await sleep(publishDelayMs);
    } catch (error) {
      failures += 1;
      console.error(`[blog-engine] Post failed: ${errorMessage(error)}`);
    }
  }

  if (failures > 0) {
    process.exitCode = 1;
  }
}

void main().catch((error) => {
  console.error(`[blog-engine] Fatal: ${errorMessage(error)}`);
  process.exitCode = 1;
});

type QueueItem = { kind: "topic"; topic: DemandTopic } | { kind: "source"; post: ScrapedPost };

function itemLabel(item: QueueItem): string {
  return item.kind === "topic" ? item.topic.title : item.post.title_tr;
}

/** A demand topic's source is the live product data; a Hemnature post brings its own. */
async function draftInput(
  item: QueueItem,
  storage: ShopifyAdapter
): Promise<{ post: ScrapedPost; brief: string }> {
  if (item.kind === "source") return { post: item.post, brief: buildTopicOverride(item.post) };
  const post = demandPost(item.topic, await storage.fetchProductsByHandle(item.topic.products));
  return { post, brief: buildDemandBrief(item.topic, post) };
}

function readEnv(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function readBooleanEnv(name: string, fallback: boolean): boolean {
  const value = readEnv(name);
  if (!value) return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function readPositiveIntegerEnv(name: string, fallback: number): number {
  const value = readEnv(name);
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
