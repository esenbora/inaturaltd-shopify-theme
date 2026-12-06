import type { AuditProduct } from "./types";
import type { CheckResult, Finding, Severity } from "./store-checks";
import type {
  DnsReading,
  Fetched,
  HttpReading,
  SiteSnapshot,
} from "./site-watch";

/**
 * Judges what `lib/site-watch.ts` read from the live site.
 *
 * Same rules as `store-checks.ts`: pure functions over data already fetched, a
 * finding names the item at fault, every check states what to do, and a check
 * that could not run sets `skipped` instead of reporting nothing. Zero findings
 * and zero coverage look the same on a dashboard and mean opposite things.
 *
 * Two readings are deliberately not findings. A 403 or 429 from the homepage is
 * the storefront's bot protection refusing this check, not the site being
 * down, and reporting it as an outage would page the client for nothing; it is
 * "did not run" with the status named. A DNS lookup that times out is likewise
 * a gap in coverage, not evidence the record changed.
 */

/** Where the apex domain must point and what www must alias. */
export const EXPECTED_APEX_IP = "23.227.38.65";
export const EXPECTED_WWW_TARGET = "shops.myshopify.com";
export const EXPECTED_NAMESERVERS = [
  "launch1.spaceship.net",
  "launch2.spaceship.net",
];

/** Days of certificate life below which it is a fault. */
export const TLS_MIN_DAYS = 21;
/** Days of domain registration below which it is a fault. */
export const DOMAIN_MIN_DAYS = 45;
/** Share of active products missing from the sitemap that is rated high. */
export const SITEMAP_HIGH_SHARE = 0.1;
/** The line the custom llms.txt template opens with. */
export const LLMS_PHRASE = "official UK distributor of INCIA Naturals";

const MS_PER_DAY = 86_400_000;
/** Statuses that mean "the bot protection said no", not "the site is down". */
const REFUSED = new Set([403, 429]);

function skip(
  key: string,
  title: string,
  severity: Severity,
  action: string,
  skipped: string,
): CheckResult {
  return { key, title, severity, why: "", action, findings: [], skipped };
}

/** Wraps a homepage-style reading: unreachable or refused becomes `skipped`. */
function unjudgeable(
  reading: Fetched<HttpReading>,
  what: string,
): string | null {
  if (!reading.ok) return `${what} could not be read. ${reading.reason}`;
  if (REFUSED.has(reading.value.status)) {
    return `${what} was refused with status ${reading.value.status}, which is the storefront's bot protection and not an outage, so this could not be judged.`;
  }
  return null;
}

const daysUntil = (iso: string, now: Date): number =>
  Math.floor((Date.parse(iso) - now.getTime()) / MS_PER_DAY);

const dateLabel = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/* ------------------------------------------------------------------ *
 * Homepage
 * ------------------------------------------------------------------ */

/** Hostname without a leading "www.", lower-cased; "" when unparseable. */
function bareHost(url: string, base?: string): string {
  try {
    return new URL(url, base).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** The href of the first <link rel="canonical">, whatever the attribute order. */
function canonicalHref(html: string): string | null {
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/\brel=["']canonical["']/i.test(tag)) continue;
    return /\bhref=["']([^"']+)["']/i.exec(tag)?.[1] ?? null;
  }
  return null;
}

export function checkSiteUp(snapshot: SiteSnapshot): CheckResult {
  const key = "site-up";
  const title = "Storefront answering";
  const action =
    "Open the storefront in a browser. If it is down, check the Shopify status page and the store's domain settings in Admin → Settings → Domains.";
  const skipped = unjudgeable(snapshot.homepage, "The homepage");
  if (skipped !== null || !snapshot.homepage.ok) {
    return skip(key, title, "high", action, skipped ?? "");
  }

  const { status, text, finalUrl } = snapshot.homepage.value;
  const expectedHost = bareHost(snapshot.origin);
  const landedHost = bareHost(finalUrl);
  const canonical = canonicalHref(text);
  const findings: Finding[] = [];
  if (status !== 200) {
    findings.push({
      id: "status",
      subject: snapshot.origin,
      detail: `The homepage answered with status ${status}, not 200.`,
    });
  } else if (landedHost !== expectedHost) {
    // A parked or hijacked domain answers 200 with a page of its own, often
    // with a canonical tag, so status and tag alone would read as healthy.
    findings.push({
      id: "redirected",
      subject: snapshot.origin,
      detail: `The homepage redirects away to ${finalUrl}, which is not the store's domain.`,
    });
  } else if (canonical === null) {
    findings.push({
      id: "canonical",
      subject: snapshot.origin,
      detail:
        'The homepage answers 200 but has no <link rel="canonical">, so search engines are left to guess the preferred address.',
    });
  } else if (bareHost(canonical, finalUrl) !== expectedHost) {
    findings.push({
      id: "canonical-host",
      subject: snapshot.origin,
      detail: `The homepage's canonical tag points at ${canonical}, not at the store's domain, so search engines credit another address.`,
    });
  }
  return {
    key,
    title,
    severity: "high",
    why: "A storefront that is down, or that has lost its canonical tag, stops selling or splits its ranking across duplicate addresses.",
    action,
    findings,
    skipped: null,
  };
}

export function checkSearchConsoleVerification(
  snapshot: SiteSnapshot,
): CheckResult {
  const key = "gsc-verification";
  const title = "Search Console verification tag";
  const action =
    "Put the google-site-verification meta tag back in the theme's head (layout/theme.liquid), using the token shown in Search Console → Settings → Ownership verification.";
  const skipped = unjudgeable(snapshot.homepage, "The homepage");
  if (skipped !== null || !snapshot.homepage.ok) {
    return skip(key, title, "medium", action, skipped ?? "");
  }

  const present = /<meta[^>]+name=["']google-site-verification["']/i.test(
    snapshot.homepage.value.text,
  );
  return {
    key,
    title,
    severity: "medium",
    why: "Without the tag Google can withdraw ownership, and the panel's Search Console figures stop with it.",
    action,
    findings: present
      ? []
      : [
          {
            id: "meta",
            subject: snapshot.origin,
            detail:
              "The homepage carries no google-site-verification meta tag.",
          },
        ],
    skipped: null,
  };
}

/* ------------------------------------------------------------------ *
 * DNS
 * ------------------------------------------------------------------ */

function records(reading: DnsReading): string[] | null {
  return reading.kind === "records" ? reading.values : null;
}

export function checkDns(snapshot: SiteSnapshot): CheckResult {
  const { dns } = snapshot;
  const findings: Finding[] = [];
  const unread: string[] = [];

  const apex = records(dns.apexA);
  if (apex === null) unread.push(dns.host);
  else if (!apex.includes(EXPECTED_APEX_IP)) {
    findings.push({
      id: "apex",
      subject: `${dns.host} (A record)`,
      detail: `Points at ${apex.length > 0 ? apex.join(", ") : "nothing"}; Shopify's address ${EXPECTED_APEX_IP} is not among them.`,
    });
  }

  const www = records(dns.wwwCname);
  if (www === null) unread.push(dns.www);
  else if (!www.includes(EXPECTED_WWW_TARGET)) {
    findings.push({
      id: "www",
      subject: `${dns.www} (CNAME)`,
      detail: `Aliases ${www.length > 0 ? www.join(", ") : "nothing"} instead of ${EXPECTED_WWW_TARGET}.`,
    });
  }

  const ns = records(dns.nameservers);
  if (ns === null) unread.push("name servers");
  else {
    const same =
      ns.length === EXPECTED_NAMESERVERS.length &&
      EXPECTED_NAMESERVERS.every((expected) => ns.includes(expected));
    if (!same) {
      findings.push({
        id: "ns",
        subject: `${dns.host} (name servers)`,
        detail: `Now ${ns.length > 0 ? ns.join(", ") : "none"}; expected ${EXPECTED_NAMESERVERS.join(" and ")}. Either the domain moved on purpose or someone else changed it.`,
      });
    }
  }

  return {
    key: "dns",
    title: "Domain pointing at Shopify",
    severity: "high",
    why: "If the apex record, the www alias or the name servers change, shoppers and crawlers stop reaching the store, and the cause is outside Shopify so nothing in the admin shows it.",
    action:
      "Check the domain's DNS in the registrar (Spaceship). If the change was not yours, restore the old records first and find out who made it second. If it was deliberate, update the expected values in lib/site-checks.ts.",
    findings,
    skipped:
      unread.length > 0 && findings.length === 0
        ? `The records for ${unread.join(", ")} could not be looked up.`
        : null,
  };
}

/* ------------------------------------------------------------------ *
 * Sitemap
 * ------------------------------------------------------------------ */

/**
 * Active products against the products the sitemap lists.
 *
 * `products` is null when the catalogue could not be read, which makes this
 * check unjudgeable rather than clean. Only ACTIVE products count: a draft is
 * correctly absent from the sitemap.
 */
export function checkSitemap(
  snapshot: SiteSnapshot,
  products: AuditProduct[] | null,
): CheckResult {
  const key = "sitemap";
  const title = "Products in the sitemap";
  const action =
    "Open /sitemap.xml and the products sitemap. A product missing from it is usually unpublished from the Online Store sales channel; publish it there, or confirm it is meant to be hidden.";
  const base = { key, title, action };

  if (!snapshot.sitemap.ok) {
    return skip(
      key,
      title,
      "medium",
      action,
      `The sitemap could not be read. ${snapshot.sitemap.reason}`,
    );
  }
  if (products === null) {
    return skip(
      key,
      title,
      "medium",
      action,
      "The product catalogue could not be read, so there is nothing to compare the sitemap against.",
    );
  }

  const sitemap = snapshot.sitemap.value;
  const why =
    "A product that is not in the sitemap is slow to be found by Google and may not be indexed at all.";

  if (REFUSED.has(sitemap.rootStatus)) {
    return skip(
      key,
      title,
      "medium",
      action,
      `The sitemap was refused with status ${sitemap.rootStatus}, which is the storefront's bot protection and not an outage, so this could not be judged.`,
    );
  }
  if (sitemap.rootStatus !== 200) {
    return {
      ...base,
      severity: "high",
      why,
      findings: [
        {
          id: "root",
          subject: `${snapshot.origin}/sitemap.xml`,
          detail: `Answered with status ${sitemap.rootStatus}, so Google has no list of pages to read.`,
        },
      ],
      skipped: null,
    };
  }
  if (!sitemap.hasProductsSitemap) {
    return {
      ...base,
      severity: "high",
      why,
      findings: [
        {
          id: "no-products",
          subject: `${snapshot.origin}/sitemap.xml`,
          detail: "The sitemap index lists no products sitemap.",
        },
      ],
      skipped: null,
    };
  }
  if (sitemap.unreadableChildren > 0) {
    return skip(
      key,
      title,
      "medium",
      action,
      `${sitemap.unreadableChildren} products sitemap${sitemap.unreadableChildren === 1 ? "" : "s"} could not be read, so a missing product could not be told from an unread one.`,
    );
  }

  const listed = new Set(sitemap.handles);
  const active = products.filter((p) => p.status === "ACTIVE");
  const missing = active.filter((p) => !listed.has(p.handle.toLowerCase()));
  const share = active.length > 0 ? missing.length / active.length : 0;

  return {
    ...base,
    severity: share > SITEMAP_HIGH_SHARE ? "high" : "medium",
    why,
    findings: missing.map((p) => ({
      id: p.handle,
      subject: p.title,
      detail: `Active, but /products/${p.handle} is not in the sitemap (${missing.length} of ${active.length} active products are missing).`,
    })),
    skipped: null,
  };
}

/* ------------------------------------------------------------------ *
 * Certificate and registration
 * ------------------------------------------------------------------ */

export function checkTls(snapshot: SiteSnapshot, now: Date): CheckResult {
  const key = "tls";
  const title = "Certificate expiry";
  const action =
    "Shopify renews its certificates itself. A certificate this close to expiry means renewal is stuck, usually from a DNS record that no longer points at Shopify. Check Admin → Settings → Domains and the DNS check above.";
  if (!snapshot.tls.ok) {
    return skip(
      key,
      title,
      "high",
      action,
      `The certificate could not be read. ${snapshot.tls.reason}`,
    );
  }

  const { validTo, untrustedBecause } = snapshot.tls.value;
  const days = daysUntil(validTo, now);
  const findings: Finding[] = [];
  if (untrustedBecause !== null) {
    findings.push({
      id: "untrusted",
      subject: snapshot.host,
      detail: `Browsers will not trust the certificate (${untrustedBecause}).`,
    });
  }
  if (days < TLS_MIN_DAYS) {
    findings.push({
      id: "expiry",
      subject: snapshot.host,
      detail:
        days < 0
          ? `The certificate expired on ${dateLabel(validTo)}.`
          : `The certificate expires on ${dateLabel(validTo)}, in ${days} ${days === 1 ? "day" : "days"}; the limit is ${TLS_MIN_DAYS}.`,
    });
  }
  return {
    key,
    title,
    severity: "high",
    why: "An expired certificate puts a full-page browser warning in front of every shopper.",
    action,
    findings,
    skipped: null,
  };
}

export function checkDomainExpiry(
  snapshot: SiteSnapshot,
  now: Date,
): CheckResult {
  const key = "domain";
  const title = "Domain registration expiry";
  const action =
    "Renew the domain at the registrar (Spaceship) and turn on auto-renew. Check the card on file has not expired.";
  if (!snapshot.domainExpiry.ok) {
    return skip(
      key,
      title,
      "high",
      action,
      `The registration could not be read. ${snapshot.domainExpiry.reason}`,
    );
  }

  const expires = snapshot.domainExpiry.value;
  const days = daysUntil(expires, now);
  return {
    key,
    title,
    severity: "high",
    why: "A lapsed domain takes the whole store offline, and every report stays green until it does.",
    action,
    findings:
      days >= DOMAIN_MIN_DAYS
        ? []
        : [
            {
              id: "expiry",
              subject: snapshot.host,
              detail:
                days < 0
                  ? `The registration expired on ${dateLabel(expires)}.`
                  : `The registration ends on ${dateLabel(expires)}, in ${days} ${days === 1 ? "day" : "days"}; the limit is ${DOMAIN_MIN_DAYS}.`,
            },
          ],
    skipped: null,
  };
}

/* ------------------------------------------------------------------ *
 * llms.txt
 * ------------------------------------------------------------------ */

export function checkLlmsTxt(snapshot: SiteSnapshot): CheckResult {
  const key = "llms-txt";
  const title = "llms.txt for AI assistants";
  const action =
    "The custom llms.txt template is missing from the live theme. Publish the theme version that contains it, then reload /llms.txt to confirm the opening line is there.";
  const skipped = unjudgeable(snapshot.llmsTxt, "/llms.txt");
  if (skipped !== null || !snapshot.llmsTxt.ok) {
    return skip(key, title, "low", action, skipped ?? "");
  }

  const { status, text } = snapshot.llmsTxt.value;
  const findings: Finding[] = [];
  const subject = `${snapshot.origin}/llms.txt`;
  if (status !== 200) {
    findings.push({
      id: "status",
      subject,
      detail: `Answered with status ${status}, so assistants find no description of the store.`,
    });
  } else if (!text.toLowerCase().includes(LLMS_PHRASE.toLowerCase())) {
    findings.push({
      id: "phrase",
      subject,
      detail: `Answers 200 but does not say "${LLMS_PHRASE}", so it is not the custom file.`,
    });
  }
  return {
    key,
    title,
    severity: "low",
    why: "llms.txt is the plain-language summary AI assistants read to learn who the store is; without it they describe INature from whatever else they find.",
    action,
    findings,
    skipped: null,
  };
}

/* ------------------------------------------------------------------ *
 * The blog engine's budget
 * ------------------------------------------------------------------ */

/**
 * Always did not run. The blog engine's OpenRouter key belongs to the client
 * and the weekly cron has been stopped since 7 November, so there is no
 * running budget to read. Listed anyway so the gap is on the page; if the cron
 * restarts, this is where a real balance check goes.
 */
export function checkAiBudget(): CheckResult {
  return skip(
    "ai-budget",
    "Blog engine AI budget",
    "low",
    "Nothing to do until the blog cron is restarted. Then read the credit balance on the client's OpenRouter account and replace this check.",
    "The blog engine's OpenRouter key belongs to the client and the cron has been stopped since 7 November, so there is no budget to read.",
  );
}

/** Every site check, in the order the page lists them. */
export function runSiteChecks(
  snapshot: SiteSnapshot,
  products: AuditProduct[] | null,
  now: Date = new Date(),
): CheckResult[] {
  return [
    checkSiteUp(snapshot),
    checkDns(snapshot),
    checkSearchConsoleVerification(snapshot),
    checkSitemap(snapshot, products),
    checkTls(snapshot, now),
    checkDomainExpiry(snapshot, now),
    checkLlmsTxt(snapshot),
    checkAiBudget(),
  ];
}
