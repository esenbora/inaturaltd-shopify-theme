import { Resolver } from "node:dns/promises";
import tls from "node:tls";
import { resolveSiteOrigin } from "@/lib/index-coverage";

/**
 * Reads the live site from outside, the way a shopper or a crawler would.
 *
 * The store checks in `lib/store-checks.ts` read Shopify's admin. This reads
 * the public side: does the homepage answer, do the DNS records still point at
 * Shopify, is the certificate about to lapse, is the domain about to expire,
 * does the sitemap list the products. Each of those has failed (or could fail)
 * without anything in the admin changing, and a domain that expires takes the
 * store down with every report still looking healthy.
 *
 * This module only fetches. It never decides what is a fault: it returns each
 * reading as `Fetched`, either the value or a short reason it could not be
 * had, and `lib/site-checks.ts` judges them. Keeping the two apart is what lets
 * a failed fetch become "did not run" instead of a pass, and lets the judging
 * be tested without a network.
 *
 * Failure reasons are written for the person reading the page. They never
 * carry a hostname, an error code or a stack: what went wrong inside is not
 * something the page needs to say, and a raw message from a library is how
 * internals leak.
 *
 * User agent: the storefront's bot protection challenges browser-like agents
 * from some addresses. This exact string and Node's default both got a 200
 * when this was written; a custom agent that says what it is also lets the
 * client recognise the traffic in their logs.
 */

export const WATCHDOG_USER_AGENT = "INatureWatchdog/1.0";
const TIMEOUT_MS = 10_000;

export type Fetched<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string };

export interface HttpReading {
  status: number;
  text: string;
  /** Where the request ended up after redirects. */
  finalUrl: string;
}

/** What a DNS lookup found: the records, or that it could not look. */
export type DnsReading =
  | { kind: "records"; values: string[] }
  | { kind: "unreadable"; reason: string };

export interface DnsSnapshot {
  host: string;
  www: string;
  apexA: DnsReading;
  wwwCname: DnsReading;
  nameservers: DnsReading;
}

export interface SitemapReading {
  /** Status of /sitemap.xml itself. */
  rootStatus: number;
  /** Whether the root is an index that lists a products sitemap. */
  hasProductsSitemap: boolean;
  /** Handles listed across every products sitemap, lower-cased. */
  handles: string[];
  /** Products sitemaps that did not answer, so `handles` may be short. */
  unreadableChildren: number;
}

export interface TlsReading {
  /** ISO timestamp the certificate stops being valid. */
  validTo: string;
  /** Null when the chain is trusted, otherwise Node's reason code. */
  untrustedBecause: string | null;
}

export interface SiteSnapshot {
  origin: string;
  host: string;
  homepage: Fetched<HttpReading>;
  llmsTxt: Fetched<HttpReading>;
  dns: DnsSnapshot;
  sitemap: Fetched<SitemapReading>;
  tls: Fetched<TlsReading>;
  /** ISO timestamp the domain registration ends. */
  domainExpiry: Fetched<string>;
}

/* ------------------------------------------------------------------ *
 * HTTP
 * ------------------------------------------------------------------ */

function reasonFor(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  return name === "TimeoutError" || name === "AbortError"
    ? "It did not answer within 10 seconds."
    : "It could not be reached.";
}

async function get(url: string, accept = "*/*"): Promise<Fetched<HttpReading>> {
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": WATCHDOG_USER_AGENT, Accept: accept },
      redirect: "follow",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return {
      ok: true,
      value: {
        status: response.status,
        text: await response.text(),
        finalUrl: response.url || url,
      },
    };
  } catch (error) {
    return { ok: false, reason: reasonFor(error) };
  }
}

function locations(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) =>
    m[1].replace(/&amp;/g, "&"),
  );
}

/** `/products/<handle>` out of a sitemap URL, lower-cased. */
function handleOf(url: string): string | null {
  try {
    const match = /^\/products\/([^/]+)\/?$/.exec(new URL(url).pathname);
    return match ? decodeURIComponent(match[1]).toLowerCase() : null;
  } catch {
    return null;
  }
}

async function readSitemap(origin: string): Promise<Fetched<SitemapReading>> {
  const root = await get(`${origin}/sitemap.xml`, "application/xml");
  if (!root.ok) return root;

  const children = locations(root.value.text).filter((url) =>
    /sitemap_products/i.test(url),
  );
  const answers = await Promise.all(children.map((url) => get(url)));

  const handles = new Set<string>();
  let unreadableChildren = 0;
  for (const answer of answers) {
    if (!answer.ok || answer.value.status !== 200) {
      unreadableChildren += 1;
      continue;
    }
    for (const url of locations(answer.value.text)) {
      const handle = handleOf(url);
      if (handle) handles.add(handle);
    }
  }

  return {
    ok: true,
    value: {
      rootStatus: root.value.status,
      hasProductsSitemap: children.length > 0,
      handles: [...handles],
      unreadableChildren,
    },
  };
}

/* ------------------------------------------------------------------ *
 * DNS
 * ------------------------------------------------------------------ */

/** Record types that simply are not there, as opposed to a lookup failing. */
const ABSENT = new Set(["ENODATA", "ENOTFOUND"]);

async function lookup(find: () => Promise<string[]>): Promise<DnsReading> {
  try {
    return {
      kind: "records",
      values: (await find()).map((v) => v.toLowerCase().replace(/\.$/, "")),
    };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && ABSENT.has(code)) {
      return { kind: "records", values: [] };
    }
    return { kind: "unreadable", reason: "The lookup did not complete." };
  }
}

async function readDns(host: string): Promise<DnsSnapshot> {
  const resolver = new Resolver({ timeout: 5000, tries: 2 });
  const www = `www.${host}`;
  const [apexA, wwwCname, nameservers] = await Promise.all([
    lookup(() => resolver.resolve4(host)),
    lookup(() => resolver.resolveCname(www)),
    lookup(() => resolver.resolveNs(host)),
  ]);
  return { host, www, apexA, wwwCname, nameservers };
}

/* ------------------------------------------------------------------ *
 * TLS
 * ------------------------------------------------------------------ */

/**
 * Connects to port 443 and reads the certificate the server presents.
 *
 * `rejectUnauthorized` is off on purpose: an expired or mismatched certificate
 * is the finding, and a handshake that refuses to complete would turn it into
 * "could not read". The trust verdict is read back from the socket instead.
 */
function readTls(host: string): Promise<Fetched<TlsReading>> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: Fetched<TlsReading>) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    const socket = tls.connect({
      host,
      port: 443,
      servername: host,
      rejectUnauthorized: false,
    });
    socket.setTimeout(TIMEOUT_MS, () =>
      done({ ok: false, reason: "It did not answer within 10 seconds." }),
    );
    socket.once("error", () =>
      done({ ok: false, reason: "It could not be reached." }),
    );
    socket.once("secureConnect", () => {
      const validTo = Date.parse(socket.getPeerCertificate().valid_to ?? "");
      if (Number.isNaN(validTo)) {
        done({ ok: false, reason: "The certificate could not be read." });
        return;
      }
      done({
        ok: true,
        value: {
          validTo: new Date(validTo).toISOString(),
          untrustedBecause: socket.authorized
            ? null
            : String(socket.authorizationError ?? "untrusted"),
        },
      });
    });
  });
}

/* ------------------------------------------------------------------ *
 * Registration expiry (RDAP)
 * ------------------------------------------------------------------ */

async function readDomainExpiry(host: string): Promise<Fetched<string>> {
  try {
    const response = await fetch(
      `https://rdap.nominet.uk/uk/domain/${encodeURIComponent(host)}`,
      {
        headers: {
          "User-Agent": WATCHDOG_USER_AGENT,
          Accept: "application/rdap+json, application/json",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      return { ok: false, reason: "The registry did not return the record." };
    }
    const data = (await response.json()) as {
      events?: { eventAction?: unknown; eventDate?: unknown }[];
    };
    const event = data.events?.find((e) => e.eventAction === "expiration");
    const date =
      typeof event?.eventDate === "string" ? Date.parse(event.eventDate) : NaN;
    if (Number.isNaN(date)) {
      return { ok: false, reason: "The registry record has no expiry date." };
    }
    return { ok: true, value: new Date(date).toISOString() };
  } catch (error) {
    return { ok: false, reason: reasonFor(error) };
  }
}

/* ------------------------------------------------------------------ *
 * The one public read
 * ------------------------------------------------------------------ */

/**
 * Reads everything the site checks judge, in parallel. Never throws: every
 * reading carries its own failure, so one dead source cannot hide the rest.
 */
export async function fetchSiteSnapshot(): Promise<SiteSnapshot> {
  const origin = resolveSiteOrigin();
  const host = new URL(origin).hostname;

  const [homepage, llmsTxt, dns, sitemap, tlsReading, domainExpiry] =
    await Promise.all([
      get(`${origin}/`, "text/html"),
      get(`${origin}/llms.txt`, "text/plain"),
      readDns(host),
      readSitemap(origin),
      readTls(host),
      readDomainExpiry(host),
    ]);

  return {
    origin,
    host,
    homepage,
    llmsTxt,
    dns,
    sitemap,
    tls: tlsReading,
    domainExpiry,
  };
}
