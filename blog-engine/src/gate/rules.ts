// Pure rule checks (regex / word lists). Each failure quotes the matched sentence.
// Source of truth: INature-Blog-Kiti/01-marka-ve-ses.md and 03-uyum-kurallari.md.
// Where the kit is ambiguous the stricter reading is used (see comments).

import { FREE_SHIPPING_MIN_GBP } from "../store-facts.js";
import { type Failure, clip, normalizeForMatch, splitSentences } from "./text.js";

/** The live threshold (store-facts.ts). The kit's £20 is out of date and now fails. */
const SHIPPING_THRESHOLD = new RegExp(`£\\s?${FREE_SHIPPING_MIN_GBP}(?:\\.00)?(?!\\d)(?![.,]\\d)`);

/**
 * 03-uyum-kurallari.md says "rakip marka adı anılmaz" but lists no names. These
 * are the brands UK shoppers compare against in the categories INCIA sells:
 * baby and family skincare, nappy care, nipple care, stretch marks, sun care,
 * deodorant, lip care and laundry. Matched whole-word, case-insensitive, so brands that are
 * also everyday words (Simple, Fussy) are left out: "a simple routine" would fail.
 */
export const COMPETITOR_BRANDS: readonly string[] = [
  "Childs Farm",
  "Child's Farm",
  "Mustela",
  "Aveeno",
  "Weleda",
  "Burt's Bees",
  "Earth Mama",
  "Bepanthen",
  "Sudocrem",
  "Metanium",
  "Lansinoh",
  "Medela",
  "Bio-Oil",
  "Palmer's",
  "Cetaphil",
  "CeraVe",
  "E45",
  "Nivea",
  "Dove",
  "Johnson's",
  "Green People",
  "Neal's Yard",
  "Faith in Nature",
  "Salt of the Earth",
  "Wild Refill",
  "Ecover",
  "Surcare",
  "Fairy Non Bio",
  "Persil",
  "Bambino Mio",
  "Kit & Kin",
  "Carmex",
  "Blistex",
  "La Roche-Posay",
  "Ultrasun",
  "Banana Boat",
  "Piz Buin",
  "Ambre Solaire",
];

/** Certificates the kit allows (01-marka-ve-ses.md, 03-uyum-kurallari.md). */
export const ALLOWED_CERTS: readonly string[] = [
  "etko",
  "cosmos natural",
  "ecocert",
  "vegan society",
  "leaping bunny",
  "brcgs",
  "gmp",
  "zero waste",
];

interface Rule {
  id: string;
  pattern: RegExp;
  message: string;
}

const HYPE: Rule[] = [
  { id: "hype:best", pattern: /\bbest\b/i, message: "'best' is a banned superlative (every 'best' is flagged; a human decides)" },
  { id: "hype:revolutionary", pattern: /\brevolution(ary|ise|ize|ised|ized)\b/i, message: "hype word" },
  { id: "hype:miracle", pattern: /\bmiracles?\b|\bmiraculous\b/i, message: "hype word" },
  { id: "hype:game-changing", pattern: /\bgame[- ]chang(ing|er|ers)\b/i, message: "hype word" },
  { id: "hype:number-one", pattern: /\bnumber (one|1)\b|\bno\.? ?1\b|(?<![\w&])#\s?1\b/i, message: "'number one' / '#1' claim" },
  { id: "hype:unbeatable", pattern: /\bunbeatable\b/i, message: "hype word" },
  { id: "hype:perfect", pattern: /\bperfect(ly|ion)?\b/i, message: "superlative; kit prefers concrete benefit" },
  { id: "hype:ultimate", pattern: /\bultimate(ly)?\b/i, message: "hype word" },
  { id: "hype:guaranteed-results", pattern: /\bguaranteed results?\b/i, message: "guaranteed results" },
  { id: "avoided:unleash", pattern: /\bunleash(es|ed|ing)?\b/i, message: "avoided word (01-marka-ve-ses.md)" },
  // 'elevated' also matches (e.g. medical use); stricter reading, human can overrule.
  { id: "avoided:elevate", pattern: /\belevat(e|es|ed|ing)\b/i, message: "avoided word (01-marka-ve-ses.md)" },
  { id: "avoided:supercharge", pattern: /\bsupercharg(e|es|ed|ing)\b/i, message: "avoided word (01-marka-ve-ses.md)" },
  { id: "avoided:seamless", pattern: /\bseamless(ly)?\b/i, message: "avoided word (01-marka-ve-ses.md)" },
  { id: "avoided:robust", pattern: /\brobust(ly|ness)?\b/i, message: "avoided word (01-marka-ve-ses.md)" },
  { id: "avoided:transform-your-life", pattern: /\btransform(s|ed|ing)? your life\b/i, message: "avoided phrase (01-marka-ve-ses.md)" },
];

const GUARANTEE_URGENCY: Rule[] = [
  { id: "promise:guarantee", pattern: /\bguarantee[ds]?\b|\bguaranteeing\b/i, message: "guarantee language" },
  { id: "promise:100-safe", pattern: /\b100\s?%\s*safe\b/i, message: "'100% safe' claim" },
  { id: "promise:risk-free", pattern: /\brisk[- ]free\b/i, message: "risk-free claim" },
  { id: "urgency:limited-time", pattern: /\blimited[- ]time\b/i, message: "false urgency" },
  { id: "urgency:hurry", pattern: /\bhurry\b/i, message: "false urgency" },
  { id: "urgency:only-left", pattern: /\bonly\s+\d+\s+(left|remaining)\b/i, message: "false scarcity" },
  { id: "urgency:act-now", pattern: /\bact now\b/i, message: "false urgency" },
  { id: "urgency:last-chance", pattern: /\blast chance\b/i, message: "false urgency" },
  { id: "urgency:today-only", pattern: /\btoday only\b/i, message: "false urgency" },
];

// 03: "hastalık adı ile iyileştirme fiilinin bir arada kullanılması yasaktır."
// Disease/condition terms: the file's table plus the conditions named in 01 and 03.
// Stricter reading: negations ("does not treat eczema") are flagged too.
const CONDITION =
  /\b(eczema|atopic|psoriasis|dermatitis|acne|rosacea|nappy rash|diaper rash|thrush|cradle cap|impetigo|ringworm|infections?|infected|bacteria|bacterial|cracked skin|stretch marks?|sunburn|wounds?|scars?)\b/i;
const CURE_VERB =
  /\b(treat(s|ed|ing|ment|ments)?|cure[sd]?|curing|heal(s|ed|ing)?|eliminat(e|es|ed|ing)|prevent(s|ed|ing)?|remed(y|ies)|kill(s|ed|ing)?|get rid of)\b/i;
const CLINICALLY_PROVEN = /\bclinically (proven|tested|shown)\b/i;

const CERT_DISALLOWED =
  /\b(soil association|usda|fair ?trade|ewg verified|iso ?\d{3,5}|b[- ]?corp|natrue|nsf|peta|halal|kosher|cosmos organic|ecocert organic)\b/i;
// "certified by X": X must contain an allowed certificate. Case-sensitive on purpose (capitalised names).
const CERT_BY = /\b(?:certified|accredited|approved|awarded|endorsed)\s+(?:by|with)\s+(?:the\s+)?([A-Z][\w&'-]*(?:\s+[A-Z][\w&'-]*){0,3})/;

const URL_RE =
  /\bhttps?:\/\/\S+|\bwww\.\S+|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|co\.uk|uk|net|org|io|eu|shop|store|app|info|tr|nl|de)\b/i;

const PROMO =
  /\b(discounts?|discounted|\d+\s?%\s*off|% off|off your (first )?order|sale|on sale|special offer|promo(tion(al)?)?|promo code|voucher|coupon|giveaway|free gift|free sample|gift with|complimentary|freebie|win a|prize draw|competition|black friday|green friday|cyber monday|bogof|buy one get|2 for 1|two for one|price drop)\b/i;
const FREE_SHIPPING = /\bfree (uk )?(delivery|shipping|postage)\b/i;

const TANNING =
  /\b(tan|tans|tanned|tanning|suntan|sun-?tanned|sun ?beds?|sunbath(e|es|ed|ing)|bronz(e|ed|ing|er)|golden glow|sun-kissed)\b/i;

const SUN_TOPIC = /\b(sunscreens?|sun cream|sun lotion|sun protection|sun ?care|spf|sun oil|sunburn)\b/i;
const BABY_TOPIC =
  /\b(baby|babies|baby's|babies'|infants?|newborns?|toddlers?|nappy|nappies|pregnan\w*|breastfe\w+|expectant|nursing (mum|mother)s?)\b/i;
const PATCH_TEST =
  /(patch[- ]test|\b(?:try|test|apply|use)\b[^.!?]{0,60}\b(?:small|little)\s+(?:amount|area|patch)|\b(?:small|little)\s+(?:amount|area|patch)\b[^.!?]{0,40}\bfirst\b)/i;
const GP_SENTENCE = "if symptoms persist, speak to your gp or health visitor.";
const SAFE_PREGNANCY = /\bsafe\b[^.!?]{0,30}\bpregnan/i;

// AI disclosure belongs to the article tag `ai-assisted`, not the body.
const AI_IN_BODY =
  /\b(ai[- ](generated|assisted|written)|(written|generated|created|produced) (by|with|using) (an? )?(ai|artificial intelligence|chatgpt|claude|gpt))\b/i;

function fail(rule: string, text: string, detail: string): Failure {
  return { check: "rules", rule, text: clip(text), detail, fixable: true };
}

function applyRules(sentences: string[], rules: Rule[], out: Failure[]): void {
  for (const s of sentences) {
    for (const r of rules) {
      const m = r.pattern.exec(s);
      if (m) out.push(fail(r.id, s, `${r.message}: matched "${m[0]}"`));
    }
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function checkRules(body: string): Failure[] {
  const out: Failure[] = [];
  const sentences = splitSentences(body);

  applyRules(sentences, HYPE, out);
  applyRules(sentences, GUARANTEE_URGENCY, out);

  for (const s of sentences) {
    // Medical: condition + cure verb in the same sentence.
    const cond = CONDITION.exec(s);
    const verb = CURE_VERB.exec(s);
    if (cond && verb) {
      out.push(fail("medical:condition+cure-verb", s, `condition "${cond[0]}" with cure verb "${verb[0]}" (03: cosmetics do not treat, cure, heal, eliminate or prevent)`));
    }
    const cp = CLINICALLY_PROVEN.exec(s);
    if (cp) out.push(fail("medical:clinically-proven", s, `"${cp[0]}" is banned unless evidence exists; the kit says leave it out`));

    // Aluminium: plain "aluminium-free" is false (potassium alum). Only "... aluminium chlorohydrate" wording is allowed.
    // Stricter reading: "no/without/free of aluminium" without "chlorohydrate" is flagged too.
    const al = /\balumin(i)?um[- ]free\b|\b(free (from|of)|no|without)\s+alumin(i)?um\b(?!\s+chlorohydrate)/i.exec(s);
    if (al) out.push(fail("claim:aluminium-free", s, `"${al[0]}": INCIA deodorants contain potassium alum (an aluminium compound); say "free from aluminium chlorohydrate"`));

    const co = /\bcertified[- ]organic\b|\bcosmos[- ]organic\b/i.exec(s);
    if (co) out.push(fail("claim:certified-organic", s, `"${co[0]}": Cosmos Natural and Cosmos Organic are different standards`));

    const cd = CERT_DISALLOWED.exec(s);
    if (cd) out.push(fail("claim:certificate-not-allowed", s, `"${cd[0]}" is not on the allowed list (${ALLOWED_CERTS.join(", ")})`));
    const cb = CERT_BY.exec(s);
    if (cb?.[1]) {
      const name = normalizeForMatch(cb[1]);
      const ok = ALLOWED_CERTS.some((c) => name.includes(c) || c.includes(name));
      if (!ok) out.push(fail("claim:certificate-not-allowed", s, `certificate "${cb[1]}" is not on the allowed list`));
    }

    for (const brand of COMPETITOR_BRANDS) {
      if (new RegExp(`\\b${escapeRe(brand)}\\b`, "i").test(s)) out.push(fail("brand:competitor", s, `competitor brand "${brand}"`));
    }

    const url = URL_RE.exec(s);
    if (url) out.push(fail("text:domain-or-url", s, `"${url[0]}": domain names and URLs stay out of body text (links go in markdown/HTML href)`));

    // Campaign, gift, discount: only the permanent conditions (free shipping over the
    // store threshold, 14-day returns, 15% newsletter).
    const promo = PROMO.exec(s);
    if (promo) {
      const newsletter15 = /15\s?%/.test(s) && /(new (customer|member)s?|newsletter|first order|sign(ing)? up|subscribe)/i.test(s);
      if (!newsletter15) out.push(fail("promo:campaign-gift-discount", s, `"${promo[0]}": only the permanent store conditions may be mentioned`));
    }
    const ship = FREE_SHIPPING.exec(s);
    if (ship && !SHIPPING_THRESHOLD.test(s)) out.push(fail("promo:free-shipping-condition", s, `"${ship[0]}" is only valid as free shipping on orders of £${FREE_SHIPPING_MIN_GBP} or more`));

    const tan = TANNING.exec(s);
    if (tan) out.push(fail("sun:tanning", s, `"${tan[0]}": tanning is never encouraged; stricter reading flags avoid-tanning sentences too`));

    const sp = SAFE_PREGNANCY.exec(s);
    if (sp) out.push(fail("pregnancy:safe-wording", s, `use "suitable for use during pregnancy" instead of "safe during pregnancy"`));

    const ai = AI_IN_BODY.exec(s);
    if (ai) out.push(fail("disclosure:in-body", s, `"${ai[0]}": AI disclosure is shown by the theme from the article tag, not in the body`));

    // Brand spelling: exactly INature and INCIA.
    for (const m of s.matchAll(/\binature\b/gi)) {
      if (m[0] !== "INature") out.push(fail("brand:spelling", s, `"${m[0]}" must be written "INature"`));
    }
    for (const m of s.matchAll(/\bincia\b/gi)) {
      if (m[0] !== "INCIA") out.push(fail("brand:spelling", s, `"${m[0]}" must be written "INCIA"`));
    }
  }

  // Whole-draft requirements.
  const whole = "(whole draft)";
  if (SUN_TOPIC.test(body)) {
    // 03: sun text must stress SPF value, reapplication and shade.
    if (!/\bspf\b/i.test(body)) out.push(fail("sun:missing-spf", whole, "sun topic without an SPF value"));
    if (!/\bre-?appl(y|ied|ies|ying|ication)\b/i.test(body)) out.push(fail("sun:missing-reapply", whole, "sun topic without reapplication advice"));
    if (!/\bshade\b/i.test(body)) out.push(fail("sun:missing-shade", whole, "sun topic without a stay-in-the-shade warning"));
  }
  if (BABY_TOPIC.test(body)) {
    // Stricter reading: any baby/pregnancy mention triggers the requirement.
    if (!PATCH_TEST.test(body)) out.push(fail("baby:missing-patch-test", whole, "baby/pregnancy draft needs a sentence saying to test a new product on a small area first"));
    if (!normalizeForMatch(body).includes(GP_SENTENCE)) out.push(fail("baby:missing-gp-sentence", whole, 'baby/pregnancy draft needs the sentence "If symptoms persist, speak to your GP or health visitor."'));
  }

  return out;
}
