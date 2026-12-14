import "dotenv/config";
import { ContentGenerator } from "blog-automation";
import { sourceCoverage } from "./coverage.js";
import { decorate } from "./decorate.js";
import { failureSummary, writeWithGate } from "./gated-write.js";
import type { KitContext } from "./kit-checks.js";
import { PatientClient } from "./llm.js";
import { PERMANENT_SYSTEM_PROMPT, buildTopicOverride } from "./prompt.js";
import {
  markProcessed,
  saveProcessedLedger,
  scrapeNewHemnaturePosts,
  type ScrapedPost,
  type ScrapeOptions,
} from "./scraper.js";
import { ShopifyAdapter, type ArticleSummary } from "./shopify-adapter.js";
import { resolveShopifyToken } from "./shopify-token.js";
import { dataForSeoCredentials, searchBlock, searchData, type SeoBrief } from "./seo-brief.js";
import { planDemandTopics, storeLinkBrief } from "./store-context.js";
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
// The blog kit's guide length is 1200 to 1800 words.
const DEFAULT_MIN_WORDS = 1200;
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

  // Every unprocessed source post is a candidate: one the blog already covers
  // is skipped below, and the next one takes its place in the batch.
  const scrapeOptions: ScrapeOptions = {};
  if (blogUrl) scrapeOptions.blogUrl = blogUrl;
  if (sitemapUrl) scrapeOptions.sitemapUrl = sitemapUrl;
  if (ledgerPath) scrapeOptions.ledgerPath = ledgerPath;

  const scrapeResult = await scrapeNewHemnaturePosts(scrapeOptions);

  console.info(
    `[blog-engine] Discovered ${scrapeResult.discoveredCount}; skipped ${scrapeResult.skippedProcessedCount}; queued ${scrapeResult.posts.length}`
  );

  const shopifyShop = readEnv("SHOPIFY_SHOP") ?? "inature-uk";
  // Static SHOPIFY_ADMIN_TOKEN if set, else a fresh client_credentials token from
  // SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET (client_credentials tokens are ~24h, so the
  // weekly cron mints a new one each run). Null (mock) only matters under DRY_RUN.
  const shopifyToken = (await resolveShopifyToken(shopifyShop)) ?? "";
  if (!dryRun && !shopifyToken) {
    throw new Error(
      "A Shopify token is required unless DRY_RUN=true: set SHOPIFY_ADMIN_TOKEN, or SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET"
    );
  }
  const shopifyBlogHandle = readEnv("SHOPIFY_BLOG_HANDLE") ?? "news";
  const shopifyBlogId = readEnv("SHOPIFY_BLOG_ID");
  const adapterConfig = (coverImageUrl: string | null): ConstructorParameters<typeof ShopifyAdapter>[0] => ({
    shop: shopifyShop,
    accessToken: shopifyToken,
    blogHandle: shopifyBlogHandle,
    dryRun,
    coverImageUrl,
    ...(shopifyBlogId ? { blogId: shopifyBlogId } : {}),
  });

  // Read once: the topic plan, the briefs, the kit's link checks and the
  // images all work from the same view of the store.
  const reader = new ShopifyAdapter(adapterConfig(null));
  const products = shopifyToken ? await reader.fetchActiveProducts() : null;
  const articles = await reader.listArticles();
  const kit: KitContext = {
    products,
    articles: articles ? new Set(articles.filter((a) => a.published).map((a) => a.handle)) : null,
  };
  const linkBrief = storeLinkBrief(articles, products);

  // Search-demand topics and Hemnature posts take turns, so a run of new
  // source posts cannot push the demand queue back, and the other way round.
  // A skipped topic stays out of the ledger, so it comes back when it fits.
  const plan = planDemandTopics(pendingDemandTopics(loadDemandTopics(), scrapeResult.ledger), articles, products);
  for (const skip of plan.skipped) console.info(`[blog-engine] Topic ${skip.id} skipped: ${skip.reason}`);
  const pendingTopics = plan.ready;
  const queue = interleave<QueueItem>(
    pendingTopics.map((topic) => ({ kind: "topic", topic })),
    scrapeResult.posts.map((post) => ({ kind: "source", post })),
    pendingTopics.length + scrapeResult.posts.length
  );
  console.info(
    `[blog-engine] Demand topics pending ${pendingTopics.length}; this run writes up to ${Math.min(batch, queue.length)} article(s)`
  );

  if (queue.length === 0) {
    return;
  }

  const openrouterKey = readEnv("OPENROUTER_API_KEY");
  if (!openrouterKey) {
    if (dryRun) {
      for (const item of queue.slice(0, batch)) {
        console.info(`[dry-run] Would write "${itemLabel(item)}" as a hidden Shopify draft`);
      }
      console.info("[dry-run] OPENROUTER_API_KEY missing; generation skipped without publishing.");
      return;
    }
    throw new Error("OPENROUTER_API_KEY is required");
  }

  // Keep this pointing at a model OpenRouter still serves. The previous default,
  // anthropic/claude-3.5-sonnet, has been retired from their catalogue, so an
  // unset OPENROUTER_MODEL would have failed every run.
  const openrouterModel = readEnv("OPENROUTER_MODEL") ?? "anthropic/claude-sonnet-5";
  const minWords = readPositiveIntegerEnv("MIN_WORDS", DEFAULT_MIN_WORDS);
  const publishDelayMs = readPositiveIntegerEnv(
    "PUBLISH_DELAY_MS",
    DEFAULT_PUBLISH_DELAY_MS
  );
  const useSourceCover = readBooleanEnv("USE_SOURCE_COVER", false);

  let ledger = scrapeResult.ledger;
  let failures = 0;
  // Read once per run, then grown with each article this run creates, so two
  // source posts on the same topic in one batch are caught too.
  let existingTitles: string[] | null = articles ? articles.flatMap((a) => [a.title, a.handle].filter(Boolean)) : null;
  // Hidden drafts count too: a second draft on the same topic wastes a write.
  let knownArticles: ArticleSummary[] | null = articles;
  // Writes attempted, failed ones included, so an outage cannot walk the whole queue.
  let attempted = 0;
  // A covered post frees its slot, so covered posts alone could walk the queue;
  // this caps the coverage calls a run may spend.
  const maxCoverageChecks = batch * 3;
  let coverageChecks = 0;

  const llm = new PatientClient({
    apiKey: openrouterKey,
    defaultModel: openrouterModel,
    // Upstream falls back to google/gemini-2.0-flash-001, which OpenRouter no
    // longer serves, and gives it 12 seconds: too short for an article. The
    // fallback only ever replaced the real error with a 404.
    fallbackModel: "",
    referer: "https://inatureltd.co.uk",
    appTitle: "INature Blog Engine",
    maxRetries: 2,
  });
  const content = new ContentGenerator({ llm, permanentPrompt: PERMANENT_SYSTEM_PROMPT, minWords });
  // Search data costs DataForSEO cents, no OpenRouter credit. Without the
  // credentials the run goes on as before, with briefs from the source alone.
  const seoCreds = dataForSeoCredentials();
  if (!seoCreds) console.info("[blog-engine] DataForSEO not configured; articles are written without search data");
  let seoCost = 0;

  for (const item of queue) {
    if (attempted >= batch) break;
    attempted += 1;
    llm.takeUsage();
    try {
      // A demand topic's keyword already comes from Search Console; a source
      // post's candidates come from the coverage check below.
      let seeds: string[] = item.kind === "topic" ? [item.topic.keyword] : [];
      if (item.kind === "source" && knownArticles) {
        if (coverageChecks >= maxCoverageChecks) {
          console.info(`[blog-engine] Coverage check limit (${maxCoverageChecks}) reached; "${itemLabel(item)}" waits for next run`);
          attempted -= 1;
          continue;
        }
        coverageChecks += 1;
        // A failed check throws into the catch below: it uses the slot and fails
        // the run, and the post stays out of the ledger for next week.
        const coverage = await sourceCoverage(llm, item.post, knownArticles);
        const used = llm.takeUsage();
        const tokens = `${used.prompt} prompt + ${used.completion} completion tokens`;
        if (coverage.coveredBy) {
          console.info(
            `[blog-engine] Skipped "${itemLabel(item)}": the blog already covers it in ${coverage.coveredBy} (${coverage.reason}; ${tokens})`
          );
          attempted -= 1;
          continue;
        }
        seeds = coverage.seeds;
        console.info(
          `[blog-engine] Coverage: "${itemLabel(item)}" is new (${coverage.reason}; seeds: ${seeds.join(", ") || "none"}; ${tokens})`
        );
      }
      let seo: SeoBrief | null = null;
      if (seoCreds) {
        const search = await searchData(seoCreds, seeds);
        if (search.brief) {
          seo = search.brief;
          seoCost += seo.cost;
          console.info(
            `[blog-engine] DataForSEO: primary keyword "${seo.seed.keyword}" (${seo.seed.volume}/month), ` +
              `${seo.related.length} related, ${seo.questions.length} questions, $${seo.cost}`
          );
        } else {
          console.warn(`[blog-engine] DataForSEO skipped for "${itemLabel(item)}": ${search.reason}; writing without search data`);
        }
      }
      console.info(`[blog-engine] Generating UK article for "${itemLabel(item)}"`);
      // The cover comes from the featured product's own gallery (no AI images,
      // no stock photos, no hotlinked Hemnature image). USE_SOURCE_COVER=true
      // falls back to the source image only when no product photo was found.
      const storage = new ShopifyAdapter(
        adapterConfig(useSourceCover && item.kind === "source" ? item.post.cover_image_url : null)
      );
      const { post, brief } = await draftInput(item, storage, linkBrief, seo);

      // Up to four model calls per post: write, list claims, and once more each
      // if the first draft fails the gate.
      const drafted = await writeWithGate(
        {
          write: (topicOverride) =>
            content.generate({
              title_en: topicOverride,
              category: "Custom",
              subcategory: null,
              outline: null,
            }),
          llm,
        },
        { topicOverride: brief, sourceHtml: post.html_tr, existing: existingTitles, kit }
      );

      const used = llm.takeUsage();
      console.info(
        `[blog-engine] Gate ${drafted.gate.verdict} after ${drafted.attempts} attempt(s) for "${drafted.post.title}"` +
          ` (${used.prompt} prompt + ${used.completion} completion tokens)`
      );
      if (drafted.gate.verdict !== "PASS") {
        console.warn(`[blog-engine] Needs review: ${failureSummary(drafted.gate)}`);
      }
      for (const warning of drafted.gate.warnings) console.warn(`[blog-engine] Gate warning: ${warning}`);

      // Images and the product box go in after the gate: they come from the
      // store, and decorate checks the store wording they carry itself.
      const decorated = products ? decorate(drafted.post.content, products) : null;
      for (const note of decorated?.notes ?? []) console.info(`[blog-engine] Review note: ${note}`);
      const problems = decorated
        ? decorated.problems
        : ["The store's products could not be read, so the draft has no cover, image or product box."];
      for (const problem of problems) console.warn(`[blog-engine] Needs review: ${problem}`);
      const needsReview = drafted.gate.verdict !== "PASS" || problems.length > 0;
      const article = decorated ? { ...drafted.post, content: decorated.content } : drafted.post;
      const articleId = await storage.saveGatedPost(article, needsReview, decorated?.cover ?? null);
      if (existingTitles) existingTitles = [...existingTitles, drafted.post.title];
      if (knownArticles) {
        knownArticles = [...knownArticles, { title: drafted.post.title, handle: drafted.post.slug, published: false }];
      }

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

  if (seoCost > 0) console.info(`[blog-engine] DataForSEO cost this run: $${Math.round(seoCost * 10_000) / 10_000}`);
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
  storage: ShopifyAdapter,
  linkBrief: string,
  seo: SeoBrief | null
): Promise<{ post: ScrapedPost; brief: string }> {
  const extras = (brief: string): string =>
    [
      brief,
      linkBrief ? `STORE LINKS (from the live store, not part of the source):\n${linkBrief}` : null,
      seo ? searchBlock(seo) : null,
    ]
      .filter((part): part is string => part !== null)
      .join("\n\n");
  if (item.kind === "source") return { post: item.post, brief: extras(buildTopicOverride(item.post)) };
  const post = demandPost(item.topic, await storage.fetchProductsByHandle(item.topic.products));
  return { post, brief: extras(buildDemandBrief(item.topic, post)) };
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
