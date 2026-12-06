import { Suspense } from "react";
import { geoMeasurementMetrics, salesMetrics } from "@/lib/metrics";
import {
  ASSISTANTS,
  ASSISTANT_LABEL,
  latestCheck,
  readAiChecks,
  readGeoTargets,
  type AiCheck,
  type GeoFigures,
  type GeoQuestion,
} from "@/lib/geo-targets";
import type { GeoMeasurement, GeoRowFigures } from "@/lib/geo-measure";
import { CHANNEL_AI_ASSISTANTS, type SalesSummary } from "@/lib/sales";
import { WINDOW_DAYS } from "@/lib/seo-changes";
import type { CacheRead } from "@/lib/cache";
import {
  Card,
  CardError,
  CardSkeleton,
  Stat,
  count,
  money,
} from "@/components/dashboard/shell";
import { seoDate } from "@/components/seo/format";

/**
 * Search & AI visibility.
 *
 * Two questions, kept apart because they are measured differently. How is the
 * store doing on the twenty searches it is trying to win, in UK Google, against
 * the 28 days before? And when someone asks an AI assistant about natural
 * skincare, does the answer name INature and link to the site?
 *
 * The first is read from Search Console. The second cannot be read by a
 * machine honestly, so it is a log kept by hand in `data/geo-ai-checks.json`
 * and the page shows the newest entry per question and assistant, or says the
 * question has not been checked. The third figure, orders that arrived from an
 * assistant, is the only one that is money.
 *
 * Everything is read-only, and each block fails on its own: a missing log does
 * not take the Search Console figures with it.
 */

export const metadata = {
  title: "Search & AI · INature Admin",
};

// Search Console and sales are cached in `lib/metrics.ts`; the page itself is
// rendered per request so a new log entry shows as soon as it is deployed.
export const dynamic = "force-dynamic";

/** Both order windows: 2 x 28 days = 56, inside the store token's 60. */
const ORDER_WINDOW_DAYS = WINDOW_DAYS;

function settled<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === "fulfilled" ? result.value : null;
}

/* ------------------------------------------------------------------ *
 * Formatting
 * ------------------------------------------------------------------ */

function signed(value: number): string {
  if (value === 0) return "0";
  return `${value > 0 ? "+" : "−"}${count(Math.abs(value))}`;
}

function position(value: number | null): string {
  return value === null ? "–" : value.toFixed(1);
}

/** Position moves the opposite way to every other figure: lower is better. */
function positionChange(current: GeoFigures, previous: GeoFigures): string {
  if (current.position === null || previous.position === null) return "–";
  const delta = current.position - previous.position;
  if (Math.abs(delta) < 0.05) return "0.0";
  return `${delta > 0 ? "+" : "−"}${Math.abs(delta).toFixed(1)}`;
}

/* ------------------------------------------------------------------ *
 * Search Console
 * ------------------------------------------------------------------ */

function FiguresRow({ row }: { row: GeoRowFigures }) {
  const { current, previous, change } = row;
  return (
    <tr className="border-t border-line/70 align-top">
      <td className="py-2.5 pr-4">
        <p className="text-sm font-medium text-ink">{row.label}</p>
        {row.page && (
          <p className="mt-0.5 break-all text-xs text-muted">{row.page}</p>
        )}
      </td>
      <td className="px-3 py-2.5 text-right tabular-nums">
        {count(current.impressions)}
        <span className="block text-xs text-muted">
          was {count(previous.impressions)} ({signed(change.impressions)})
        </span>
      </td>
      <td className="px-3 py-2.5 text-right tabular-nums">
        {count(current.clicks)}
        <span className="block text-xs text-muted">
          was {count(previous.clicks)} ({signed(change.clicks)})
        </span>
      </td>
      <td className="py-2.5 pl-3 text-right tabular-nums">
        {position(current.position)}
        <span className="block text-xs text-muted">
          was {position(previous.position)} (
          {positionChange(current, previous)})
        </span>
      </td>
    </tr>
  );
}

function SearchCard({ read }: { read: CacheRead<GeoMeasurement> | null }) {
  const title = "Target searches, UK Google";
  if (read === null) {
    return <CardError title={title} source="Search Console" />;
  }
  const m = read.value;
  if (!m.configured) {
    return (
      <Card title={title} tone="attention">
        <p className="text-sm text-terracotta-dark">
          Search Console is not connected to this panel, so no target can be
          measured.
        </p>
      </Card>
    );
  }
  if (m.current === null || m.previous === null || m.branded === null) {
    return (
      <Card title={title} tone="attention">
        <p className="text-sm text-terracotta-dark">
          Search Console returned no dates for the last two weeks, so the
          windows cannot be placed yet.
        </p>
      </Card>
    );
  }

  const rows = [...m.targets].sort(
    (a, b) => b.current.impressions - a.current.impressions,
  );
  const sum = (
    which: "current" | "previous",
    field: "impressions" | "clicks",
  ) => rows.reduce((total, r) => total + r[which][field], 0);

  return (
    <Card
      title={title}
      ageMs={read.ageMs}
      stale={read.stale}
      description={`Each target sums its spelling variants, matched exactly and ignoring case. ${seoDate(m.current.startDate)} to ${seoDate(m.current.endDate)} against ${seoDate(m.previous.startDate)} to ${seoDate(m.previous.endDate)}, ${WINDOW_DAYS} days each. Position is weighted by impressions; lower is better.`}
    >
      <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
        <Stat
          label="Target impressions"
          value={count(sum("current", "impressions"))}
          note={`was ${count(sum("previous", "impressions"))}`}
        />
        <Stat
          label="Target clicks"
          value={count(sum("current", "clicks"))}
          note={`was ${count(sum("previous", "clicks"))}`}
        />
        <Stat
          label="Brand impressions"
          value={count(m.branded.current.impressions)}
          note={`was ${count(m.branded.previous.impressions)} (control)`}
        />
        <Stat
          label="Search data through"
          value={m.dataThrough ? seoDate(m.dataThrough) : "–"}
          note="Google runs 2 to 5 days behind"
        />
      </div>

      {m.capped && (
        <p className="mt-5 text-sm text-terracotta-dark">
          A window returned the maximum number of queries Search Console sends
          in one answer, so a variant in the missing tail would show as zero.
        </p>
      )}

      <div className="mt-6 overflow-x-auto">
        <table className="w-full min-w-[34rem] text-left text-sm">
          <thead>
            <tr className="card-subhead">
              <th className="pb-2 pr-4 font-medium">Target</th>
              <th className="px-3 pb-2 text-right font-medium">Impressions</th>
              <th className="px-3 pb-2 text-right font-medium">Clicks</th>
              <th className="pb-2 pl-3 text-right font-medium">Position</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <FiguresRow key={row.id} row={row} />
            ))}
            <FiguresRow row={m.branded} />
          </tbody>
        </table>
      </div>
      <p className="mt-4 text-xs text-muted">
        The last row is the control: searches for the brand itself. If it moves
        as much as the targets do, the cause is the season, not the work.
      </p>
    </Card>
  );
}

/* ------------------------------------------------------------------ *
 * AI assistants: orders
 * ------------------------------------------------------------------ */

function aiFigures(summary: SalesSummary) {
  const now = summary.channels.find((c) => c.channel === CHANNEL_AI_ASSISTANTS);
  const before = summary.previous?.channels.find(
    (c) => c.channel === CHANNEL_AI_ASSISTANTS,
  );
  return {
    orders: now?.orders ?? 0,
    revenue: now?.revenue ?? 0,
    previous: summary.previous
      ? { orders: before?.orders ?? 0, revenue: before?.revenue ?? 0 }
      : null,
  };
}

function OrdersCard({ read }: { read: CacheRead<SalesSummary> | null }) {
  const title = "Orders from AI assistants";
  if (read === null) return <CardError title={title} source="Shopify orders" />;

  const figures = aiFigures(read.value);
  return (
    <Card
      title={title}
      ageMs={read.ageMs}
      stale={read.stale}
      description={`Orders in the last ${ORDER_WINDOW_DAYS} days against the ${ORDER_WINDOW_DAYS} before, whose referrer is ChatGPT, Perplexity, Gemini, Copilot or Claude, or whose link carries their utm_source. Read from Shopify's own referrer record, so a shopper who copied the address instead of clicking is counted as direct.`}
    >
      <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
        <Stat
          label="Orders"
          value={count(figures.orders)}
          note={
            figures.previous ? `was ${count(figures.previous.orders)}` : undefined
          }
        />
        <Stat
          label="Revenue"
          value={money(figures.revenue)}
          note={
            figures.previous
              ? `was ${money(figures.previous.revenue)}`
              : undefined
          }
        />
        <Stat
          label="Share of orders"
          value={
            read.value.orders > 0
              ? `${((figures.orders / read.value.orders) * 100).toFixed(1)}%`
              : "–"
          }
          note={`${count(read.value.orders)} orders in all`}
        />
      </div>
      {figures.previous === null && (
        <p className="mt-5 text-sm text-terracotta-dark">
          The earlier window could not be read, so there is no comparison.
        </p>
      )}
      {read.value.errors && read.value.errors.length > 0 && (
        <p className="mt-5 text-sm text-terracotta-dark">
          Shopify answered only in part, so these figures may be short.
        </p>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ *
 * AI assistants: the hand-kept log
 * ------------------------------------------------------------------ */

function Answer({ check }: { check: AiCheck | null }) {
  if (check === null) {
    return <span className="text-xs text-muted">Not checked yet</span>;
  }
  return (
    <span className="text-xs">
      <span className="block text-ink">
        {check.mentioned ? "Named" : "Not named"}
        {" · "}
        {check.cited ? "linked" : "not linked"}
      </span>
      <span className="block text-muted">
        {seoDate(check.date)}
        {check.sources.length > 0 ? ` · ${check.sources.join(", ")}` : ""}
      </span>
      {check.note && <span className="block text-muted">{check.note}</span>}
    </span>
  );
}

function QuestionGroup({
  heading,
  questions,
  checks,
}: {
  heading: string;
  questions: GeoQuestion[];
  checks: AiCheck[];
}) {
  return (
    <div className="mt-6 first:mt-0">
      <h3 className="card-subhead">{heading}</h3>
      {questions.length === 0 ? (
        <p className="mt-2 text-sm text-muted">None.</p>
      ) : (
        <ul className="mt-2 divide-y divide-line/70">
          {questions.map((q) => (
            <li key={q.id} className="py-3 first:pt-0">
              <p className="text-sm font-medium text-ink">{q.question}</p>
              <dl className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-3 lg:grid-cols-5">
                {ASSISTANTS.map((assistant) => (
                  <div key={assistant}>
                    <dt className="text-xs font-medium text-muted">
                      {ASSISTANT_LABEL[assistant]}
                    </dt>
                    <dd>
                      <Answer check={latestCheck(checks, q.id, assistant)} />
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AssistantsCard({ questions }: { questions: GeoQuestion[] }) {
  const title = "What AI assistants say";
  let checks: AiCheck[];
  try {
    checks = readAiChecks();
  } catch {
    return (
      <Card title={title} tone="attention">
        <p className="text-sm text-terracotta-dark">
          The answer log does not validate, so nothing can be shown.
        </p>
        <p className="mt-1 text-sm text-muted">
          Check <code className="text-ink">admin/data/geo-ai-checks.json</code>:
          every entry needs a YYYY-MM-DD date, a question id from the list
          below, one of the five assistants, and mentioned, cited and sources.
        </p>
      </Card>
    );
  }

  return (
    <Card
      title={title}
      description="Written down by hand: someone asks the question, reads the answer and logs whether INature or INCIA was named and whether inatureltd.co.uk was linked. The newest entry for each question and assistant is shown."
    >
      {checks.length === 0 && (
        <p className="mb-5 text-sm text-muted">
          Nothing has been logged yet. Entries go in{" "}
          <code className="text-ink">admin/data/geo-ai-checks.json</code>.
        </p>
      )}
      <QuestionGroup
        heading="Questions that name the brand"
        questions={questions.filter((q) => q.branded)}
        checks={checks}
      />
      <QuestionGroup
        heading="Questions that do not"
        questions={questions.filter((q) => !q.branded)}
        checks={checks}
      />
    </Card>
  );
}

/* ------------------------------------------------------------------ *
 * Page
 * ------------------------------------------------------------------ */

async function GeoBody() {
  let questions: GeoQuestion[];
  try {
    questions = readGeoTargets().aiQuestions;
  } catch {
    return (
      <Card title="Search & AI" tone="attention">
        <p className="text-sm text-terracotta-dark">
          The target list does not validate, so nothing can be shown or
          measured.
        </p>
        <p className="mt-1 text-sm text-muted">
          Check <code className="text-ink">admin/data/geo-targets.json</code>.
        </p>
      </Card>
    );
  }

  const [searchResult, ordersResult] = await Promise.allSettled([
    geoMeasurementMetrics(),
    salesMetrics(ORDER_WINDOW_DAYS),
  ]);

  return (
    <div className="grid gap-5">
      <SearchCard read={settled(searchResult)} />
      <OrdersCard read={settled(ordersResult)} />
      <AssistantsCard questions={questions} />
    </div>
  );
}

export default function GeoPage() {
  return (
    <main className="mx-auto w-full max-w-6xl px-6 py-10 sm:py-12">
      <header className="mb-7">
        <p className="page-eyebrow">INature UK</p>
        <h1 className="page-title mt-2">Search &amp; AI</h1>
        <p className="page-standfirst mt-3">
          How the store is found, in UK Google and in AI assistants. Twenty
          target searches against the {WINDOW_DAYS} days before, the orders
          assistants have sent, and a hand-kept log of what they answer when
          asked. Nothing here changes anything.
        </p>
        <hr className="rule-soft mt-6" />
      </header>

      <Suspense
        fallback={
          <div className="grid gap-5">
            <CardSkeleton title="Target searches, UK Google" lines={6} />
            <CardSkeleton title="Orders from AI assistants" lines={3} />
            <CardSkeleton title="What AI assistants say" lines={6} />
          </div>
        }
      >
        <GeoBody />
      </Suspense>
    </main>
  );
}
