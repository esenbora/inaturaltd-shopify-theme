import {
  GSC_SCOPE,
  getGoogleAccessToken,
  isAnalyticsConfigured,
  postJson,
  readEnv,
  toIsoDate,
  daysAgoDate,
  toNumber,
} from "@/lib/google-auth";
import { firstKey, gscRows } from "@/lib/gsc";
import { addDays, WINDOW_DAYS } from "@/lib/seo-changes";
import {
  changeBetween,
  readGeoTargets,
  sumVariants,
  type GeoChange,
  type GeoFigures,
  type QueryTotals,
} from "@/lib/geo-targets";

/**
 * Reads Search Console for the Search & AI page.
 *
 * Two complete 28-day windows: the latest 28 days Google has published and
 * the 28 before them. One request finds the last published day (the same
 * anchoring `fetchGscSummary` uses, because the lag is not a constant), then
 * exactly one request per window returns every UK query row. Twenty targets
 * and the branded group are all cut from those two responses here, so the
 * figures cannot disagree about the period and the cost does not grow with
 * the number of targets. The caller holds the answer for hours
 * (`lib/metrics.ts`).
 */

/** How far back to look for the last published day. Google runs 2 to 5 behind. */
const PROBE_DAYS = 14;

/**
 * Rows per window, the most the API returns in one answer. A window that
 * reaches it is reported as capped rather than read as complete: variants in
 * the missing tail would show as zero.
 */
const QUERY_ROW_LIMIT = 25_000;

const UK_ONLY = [
  {
    filters: [{ dimension: "country", operator: "equals", expression: "gbr" }],
  },
];

export interface GeoWindow {
  startDate: string;
  endDate: string;
}

export interface GeoRowFigures {
  id: string;
  label: string;
  /** The page meant to answer these searches; null for the branded group. */
  page: string | null;
  current: GeoFigures;
  previous: GeoFigures;
  change: GeoChange;
}

export interface GeoMeasurement {
  configured: boolean;
  /** The last day Google had published when this was read. */
  dataThrough: string | null;
  current: GeoWindow | null;
  previous: GeoWindow | null;
  targets: GeoRowFigures[];
  branded: GeoRowFigures | null;
  /** True when a window returned as many rows as were asked for. */
  capped: boolean;
}

function totalsByQuery(data: unknown): QueryTotals {
  const byQuery: QueryTotals = new Map();
  for (const row of gscRows(data)) {
    const query = firstKey(row).trim().toLowerCase();
    if (query.length === 0) continue;
    const impressions = toNumber(row.impressions);
    const held = byQuery.get(query) ?? {
      impressions: 0,
      clicks: 0,
      weightedPosition: 0,
    };
    byQuery.set(query, {
      impressions: held.impressions + impressions,
      clicks: held.clicks + toNumber(row.clicks),
      weightedPosition:
        held.weightedPosition + toNumber(row.position) * impressions,
    });
  }
  return byQuery;
}

/**
 * Measures every target and the branded group against Search Console UK.
 *
 * Throws when the targets file does not validate or Google cannot be read.
 */
export async function measureGeoTargets(): Promise<GeoMeasurement> {
  const file = readGeoTargets();

  if (!isAnalyticsConfigured()) {
    return {
      configured: false,
      dataThrough: null,
      current: null,
      previous: null,
      targets: [],
      branded: null,
      capped: false,
    };
  }

  const env = readEnv();
  const token = await getGoogleAccessToken([GSC_SCOPE]);
  const url = `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(
    env.gscSiteUrl,
  )}/searchAnalytics/query`;
  const ask = (body: Record<string, unknown>) => postJson(url, token, body);

  const calendar = await ask({
    startDate: toIsoDate(daysAgoDate(PROBE_DAYS)),
    endDate: toIsoDate(daysAgoDate(0)),
    dimensions: ["date"],
    rowLimit: PROBE_DAYS + 1,
  });
  const dataThrough =
    gscRows(calendar)
      .map(firstKey)
      .filter((date) => date.length > 0)
      .sort()
      .at(-1) ?? null;

  if (dataThrough === null) {
    return {
      configured: true,
      dataThrough: null,
      current: null,
      previous: null,
      targets: [],
      branded: null,
      capped: false,
    };
  }

  const current: GeoWindow = {
    startDate: addDays(dataThrough, -(WINDOW_DAYS - 1)),
    endDate: dataThrough,
  };
  const previous: GeoWindow = {
    startDate: addDays(current.startDate, -WINDOW_DAYS),
    endDate: addDays(current.startDate, -1),
  };

  const [currentData, previousData] = await Promise.all(
    [current, previous].map((window) =>
      ask({
        ...window,
        dimensions: ["query"],
        rowLimit: QUERY_ROW_LIMIT,
        dimensionFilterGroups: UK_ONLY,
      }),
    ),
  );
  const capped = [currentData, previousData].some(
    (data) => gscRows(data).length >= QUERY_ROW_LIMIT,
  );

  const now = totalsByQuery(currentData);
  const before = totalsByQuery(previousData);
  const figures = (
    id: string,
    label: string,
    page: string | null,
    queries: string[],
  ): GeoRowFigures => {
    const c = sumVariants(now, queries);
    const p = sumVariants(before, queries);
    return { id, label, page, current: c, previous: p, change: changeBetween(c, p) };
  };

  return {
    configured: true,
    dataThrough,
    current,
    previous,
    targets: file.targets.map((t) => figures(t.id, t.label, t.page, t.queries)),
    branded: figures("branded", file.branded.label, null, file.branded.queries),
    capped,
  };
}
