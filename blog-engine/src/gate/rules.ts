// Pure rule checks (regex / word lists). Each failure quotes the matched sentence.
// Source of truth: the client's brand rules and blog kit (13 Dec 2026) and Ferhat's
// certificate list of the same day; product facts live in ../catalogue.ts.
// Where the kit is ambiguous the stricter reading is used (see comments).

import { type CatalogueEntry, namedEntries } from "../catalogue.js";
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
  // Named in the client's brand rules (13 Dec 2026).
  "Kokoso",
  "Nala's Baby",
  "Little Butterfly London",
  "HemNature",
];

/**
 * Certificates the kit allows. COSMOS Organic and COSMOS Natural are tied to named
 * products by the product-aware rules below; the rest only in general terms.
 */
export const ALLOWED_CERTS: readonly string[] = [
  "etko",
  "cosmos",
  "cosmos natural",
  "cosmos organic",
  "ecocert",
  "vegan society",
  "leaping bunny",
  "brcgs",
  "brc",
  "gmp",
  "zero waste",
];

interface Rule {
  id: string;
  pattern: RegExp;
  message: string;
  /** Spans removed from the sentence before matching (global regex), e.g. a negated use. */
  ignore?: RegExp;
}

// "not a guarantee", "no guarantee", "cannot guarantee", "never be guaranteed": a disclaimer, not a promise.
const NOT_GUARANTEE = /\b(?:not|no|never|isn'?t|aren'?t|cannot|can'?t|without)\s+(?:(?:a|any|be|been|always|ever)\s+)?guarantee[ds]?\b/gi;

const HYPE: Rule[] = [
  { id: "hype:best", pattern: /\bbest\b/i, message: "'best' is a banned superlative (every 'best' is flagged; a human decides)" },
  { id: "hype:revolutionary", pattern: /\brevolution(ary|ise|ize|ised|ized)\b/i, message: "hype word" },
  { id: "hype:miracle", pattern: /\bmiracles?\b|\bmiraculous\b/i, message: "hype word" },
  { id: "hype:game-changing", pattern: /\bgame[- ]chang(ing|er|ers)\b/i, message: "hype word" },
  { id: "hype:number-one", pattern: /\bnumber (one|1)\b|\bno\.? ?1\b|(?<![\w&])#\s?1\b/i, message: "'number one' / '#1' claim" },
  { id: "hype:unbeatable", pattern: /\bunbeatable\b/i, message: "hype word" },
  {
    id: "hype:perfect",
    // "perfectly normal / good / fine" is an everyday intensifier, not a product superlative.
    pattern: /\bperfect(?:ion)?\b|\bperfectly\b(?!\s+(?:normal|good|fine|reasonable|okay|ok|common|understandable|acceptable|usual)\b)/i,
    message: "superlative; kit prefers concrete benefit",
  },
  { id: "hype:ultimate", pattern: /\bultimate(ly)?\b/i, message: "hype word" },
  { id: "hype:guaranteed-results", pattern: /\bguaranteed results?\b/i, message: "guaranteed results" },
  { id: "avoided:unleash", pattern: /\bunleash(es|ed|ing)?\b/i, message: "avoided word (01-marka-ve-ses.md)" },
  // 'elevated' also matches (e.g. medical use); stricter reading, human can overrule.
  { id: "avoided:elevate", pattern: /\belevat(e|es|ed|ing)\b/i, message: "avoided word (01-marka-ve-ses.md)" },
  { id: "avoided:supercharge", pattern: /\bsupercharg(e|es|ed|ing)\b/i, message: "avoided word (01-marka-ve-ses.md)" },
  { id: "avoided:seamless", pattern: /\bseamless(ly)?\b/i, message: "avoided word (01-marka-ve-ses.md)" },
  { id: "avoided:robust", pattern: /\brobust(ly|ness)?\b/i, message: "avoided word (01-marka-ve-ses.md)" },
  { id: "avoided:transform-your-life", pattern: /\btransform(s|ed|ing)? your life\b/i, message: "avoided phrase (01-marka-ve-ses.md)" },
  { id: "hype:award-winning", pattern: /\baward[- ]winning\b/i, message: "banned in the brand rules" },
];

// Phrases the blog kit names as filler (style section).
const STYLE: Rule[] = [
  { id: "style:banned-phrase", pattern: /\bin today'?s (fast[- ]paced|busy|modern) world\b/i, message: "filler opening named in the kit" },
  { id: "style:banned-phrase", pattern: /\bwhen it comes to\b/i, message: "filler phrase named in the kit" },
  { id: "style:banned-phrase", pattern: /\blet'?s dive in\b|\bdive (?:deep )?into\b|\bdeep dive\b/i, message: "filler phrase named in the kit" },
  { id: "style:banned-phrase", pattern: /\bit'?s not just (?:a |an |about )?\w+[^.!?]{0,40}\bit'?s\b|\bnot just \w+, (?:it'?s|but)\b/i, message: "'It's not just X, it's Y' construction" },
  { id: "style:banned-phrase", pattern: /\bwe understand how frustrating\b/i, message: "filler phrase named in the kit" },
  { id: "style:banned-phrase", pattern: /\blook no further\b/i, message: "filler phrase" },
  { id: "style:emoji", pattern: /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, message: "no emoji in articles" },
];

// Brand rules (13 Dec 2026): banned outright, whatever the context.
const BANNED_CLAIMS: Rule[] = [
  { id: "claim:safe", pattern: /\bsafe(?:ty|ly|r|st)?\b/i, message: "'safe' and 'family safety' are banned; say 'suitable for'" },
  { id: "claim:bioarge", pattern: /\bbio ?arge\b/i, message: "BioArge is a test laboratory, not a certificate; leave it out" },
  { id: "claim:customer-count", pattern: /\b50,?000\b|\b50k\b|\bfifty thousand\b/i, message: "the 50,000 families figure is not used any more" },
  { id: "sun:banned-term", pattern: /\bwater ?proof\b|\bwater[- ]resistant\b|\bsun ?block\b|\ball[- ]day protection\b/i, message: "banned sun care term; say reapply at least every two hours" },
  {
    id: "claim:hair-growth",
    pattern: /\b(?:re)?grow(?:s|th|ing)?\b[^.!?]{0,30}\b(?:hair|lash\w*|brows?|eyebrows?)\b|\b(?:hair|lash\w*|brows?|eyebrows?)\b[^.!?]{0,30}\b(?:re)?grow(?:s|th|ing)?\b|\bhair (?:loss|fall)\b|\bthicker hair\b|\blonger lashes\b/i,
    message: "no growth or hair loss claims; lashes may look fuller, hair may look glossy",
  },
];

const GUARANTEE_URGENCY: Rule[] = [
  { id: "promise:guarantee", pattern: /\bguarantee[ds]?\b|\bguaranteeing\b/i, message: "guarantee language", ignore: NOT_GUARANTEE },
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
export const CONDITION =
  /\b(eczema|atopic|psoriasis|dermatitis|acne|rosacea|nappy rash|diaper rash|thrush|cradle cap|impetigo|ringworm|infections?|infected|bacteria|bacterial|cracked skin|stretch marks?|sunburn|wounds?|scars?)\b/i;
export const CURE_VERB =
  /\b(treat(s|ed|ing|ment|ments)?|cure[sd]?|curing|heal(s|ed|ing)?|eliminat(e|es|ed|ing)|prevent(s|ed|ing)?|remed(y|ies)|kill(s|ed|ing)?|get rid of)\b/i;
const CLINICALLY_PROVEN = /\bclinically (proven|tested|shown)\b/i;

const CERT_DISALLOWED =
  /\b(soil association|usda|fair ?trade|ewg verified|iso ?\d{3,5}|b[- ]?corp|natrue|nsf|peta|halal|kosher|ecocert organic)\b/i;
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

const ORGANIC = /\b(?:certified[- ])?organic\b/i;
const COSMOS = /\bcosmos(?:\s+(natural|organic))?\b/i;
// The kit explains a COSMOS level in one sentence when it first comes up. That
// sentence names the standard, not a product, and is allowed as long as it stays so.
// A sentence that refers back to the product named in the sentence before it:
// "It is also COSMOS Natural certified." The product rules read the previous sentence's products.
const REFERS_BACK =
  /^\s*(?:it|its|this|that|they|these|both|the (?:cream|gel|gel cream|balm|oil|soap|stick|spray|deodorant|roll-on|lotion|shampoo|wash|formula|product|set))\b|\b(?:it|its|they|them)\b/i;
// A singular product phrase ("our nappy cream", "a barrier balm", "the whole range") is a
// rival for what "it" means, so a sentence that has one ends the chain. Plurals ("other
// deodorants") cannot be "it", and "like a balm" / "as a product" describe the product
// the chain already carries.
const RIVAL_ANTECEDENT =
  /(?<!\b(?:like|as|is|was|into)\s)\b(?:our|your|their|the|a|an|another|each|every|this|that)\s+(?:(?!of\b)[\w-]+\s+){0,2}(?:cream|balm|gel|soap|shampoo|lotion|wash|deodorant|roll-on|spray|sunscreen|toothpaste|serum|mask|stick|oil|product|range|line|collection|set|bundle|kit)\b/i;
// "The cream ..." at the start of a sentence refers back; "It is a light gel cream." describes.
const OWN_REFERENCE = /^\W*(?:(?:the|this|that)\s+(?:gel cream|cream|gel|balm|oil|soap|stick|spray|deodorant|roll-on|lotion|shampoo|wash|formula|product|set)\b|it(?:\s+is|['’]s)\s+an?\s+)/i;
// The one shape in which "It" (or "The cream") may carry a certificate over from the
// sentence before: "It is also COSMOS Natural certified (ETKO) as a product." Anything
// more ("It and the nappy cream are both ...", "... as is the balm", "... like the whole
// range") can tie the certificate to something else, so that sentence names its product.
const BORROWED_CERTIFICATE = new RegExp(
  String.raw`^\W*(?:it(?:['’]s|\s+is|\s+has\s+been|\s+was)|(?:the|this)\s+(?:gel cream|cream|gel|balm|oil|soap|stick|spray|deodorant|roll-on|lotion|shampoo|wash|formula|product)\s+(?:is|has\s+been|was))` +
    String.raw`(?:\s+(?:also|now|fully|officially|proudly))*\s+` +
    String.raw`(?:(?:cosmos\s+(?:natural|organic)|organic)\s+)?certified` +
    String.raw`(?:\s+(?:cosmos\s+(?:natural|organic)|organic)|\s+to\s+the\s+cosmos\s+(?:natural|organic)\s+standard)?` +
    String.raw`(?:\s+by\s+etko|\s*\(\s*etko\s*\))?(?:\s+as\s+a\s+product)?(?:\s+too|\s+as\s+well)?\s*[.!]?\s*$`,
  "i",
);
// A certificate needs a stricter reading than RIVAL_ANTECEDENT (third review, 14 Dec).
// Only "a"/"an" after "like", "as", "is", "into" or a comma describes the product ("like a
// soft balm", ", a mineral sunscreen"); "like the nappy cream" and "as is our balm" bring
// in a second product. "A regular deodorant" and "your usual lotion" are no product at all.
const PRODUCT_NOUN = String.raw`(?:gel cream|cream|balm|gel|soap|shampoo|lotion|wash|deodorant|roll-on|spray|sunscreen|toothpaste|serum|mask|stick|oil|butter|bath(?!\s*time)|box|bar|wipe|cleanser|conditioner|mist|scrub|toner|moisturi[sz]er|powder|product|range(?!\s+of\b)|line(?!\s+of\b)|collection(?!\s+of\b)|set(?!\s+of\b)|bundle|kit)`;
const GENERIC = String.raw`(?:regular|usual|normal|typical|conventional|ordinary|standard|everyday|shop-bought|supermarket|mainstream)`;
const SECOND_PRODUCT = new RegExp(
  String.raw`(?:\b(?:our|their|the|another|each|every|this|that)\s+|(?:(?<!\b(?:(?:un)?like|as|in|into)\s+|(?<!\b(?:as|so)\s+)\b(?:is|was)\s+|,\s*)\ban?|\byour)\s+(?!${GENERIC}\b))` +
    String.raw`(?:(?!of\b)[\w'’-]+\s+){0,2}${PRODUCT_NOUN}(?![\w-])`,
  "i",
);
// A second product with no determiner: "and nappy cream", "Nappy cream vs ...".
const LINKED_PRODUCT = new RegExp(
  String.raw`\b(?:and|or|vs\.?|versus|plus|alongside|with)\s+(?!(?:an?|the|our|your|their|this|that|another|each|every|its)\b)(?:[\w'’-]+\s+){0,2}?` +
    String.raw`(?:cream|balm|gel|soap|shampoo|lotion|deodorant|roll-on|sunscreen|toothpaste|serum|wipe|cleanser|conditioner|moisturi[sz]er|bath(?!\s*time))(?![\w-])` +
    String.raw`|(?<!\b(?:an?|like|as|than)\s+(?:[\w'’-]+\s+){0,2})\b(?:cream|balm|gel|soap|shampoo|lotion|deodorant|roll-on|sunscreen|toothpaste|serum|wipe|bath)\s+(?:and|or|vs\.?|versus|plus)\s`,
  "i",
);
// Plurals and whole ranges cannot be "it", but next to a certificate they share it:
// "and our baby wipes", "like all our products", "so is everything else we stock".
const OTHER_PRODUCTS =
  /\b(?:creams|balms|gels|soaps|shampoos|lotions|deodorants|roll-ons|sunscreens|serums|wipes|products|ranges|kits|bundles|boxes|bars|cleansers|moisturi[sz]ers|conditioners|toothpastes)\b|\b(?:the|our|your|their|these|those|other|many|some|all)\s+(?:[\w'’-]+\s+){0,2}?(?:oils|butters)\b|\beverything\s+(?:else|we|incia|in\s+(?:the|our)\s+(?:range|shop))\b|\banything\s+else\b|\ball\s+(?:of\s+)?(?:our|incia)\b|\bthe\s+(?:whole|entire|rest\s+of\s+the)\s+(?:incia\s+)?(?:range|line|collection|lot|catalogue|shop)\b/i;
const CLAUSE_BREAK = /;|,\s*(?:and|but|while|whereas)\s+(?!(?:so|as|nor|neither)\b)/i;
// "The cream" in a sentence about the Nipple Cream is that cream, not a second product.
const BARE_REFERENCE =
  /\b(?:the|this|that)\s+(gel cream|cream|gel|balm|oil|soap|stick|spray|deodorant|roll-on|lotion|shampoo|wash|sunscreen|toothpaste|serum|cleanser|formula|product)(?![\w-])(?!\s+(?:cream|balm|gel|soap|stick|spray|lotion|shampoo|wash|oil)\b)/gi;
const BEFORE_COMPARISON = /\b(?:as|so|like|unlike|than|with|alongside|vs\.?|versus|plus|and|or)\s+(?:(?:is|are|was|does|do)\s+)?$/i;
// "The nappy cream is too." carries the certificate of the sentence before it.
const ELLIPSIS = new RegExp(
  [
    String.raw`\b(?:is|are|was|were|does|do|has|have)\s*,?\s*(?:too|also|as\s+well)\s*[.!]?\s*$`,
    String.raw`^\W*(?:and\s+)?(?:the|our|your|this|that|its)\s+(?:[\w'’-]+\s+){0,3}?${PRODUCT_NOUN}s?\s*,?\s*too\s*[.!]?\s*$`,
    String.raw`^\W*(?:and\s+)?(?:so|as|nor|neither)\s+(?:is|are|was|were|does|do|has|have)\b`,
    String.raw`^\W*(?:the\s+)?same\s+(?:goes|applies|is\s+true|holds)\b`,
    String.raw`\bthe\s+same\s+(?:is\s+true|goes|applies|holds)\s+(?:of|for)\b`,
    String.raw`\bis\s+no\s+exception\b`,
    String.raw`\bsame\s+(?:certif\w*|cosmos|standard|label|signature|seal|stamp|badge)`,
    String.raw`^\W*(?:likewise|ditto|similarly)\b`,
    String.raw`\bditto\b`,
  ].join("|"),
  "i",
);
// A heading or a question passes the certificate before it on to the next sentence.
const ENDS_STATEMENT = /[.!]["'’”)]*\s*$/;
const COSMOS_DEFINITION = /^\s*(?:the )?cosmos (?:natural|organic)(?: certification| standard| signature| label)? (?:means|shows|indicates|confirms|requires|adds|goes)\b/i;
const VEGAN = /\bvegan\b/i;
const NOT_VEGAN = /\b(?:not|never|isn'?t|aren'?t)\b[^.!?]{0,20}\bvegan\b/i;
const VEGAN_SOCIETY = /\bthe vegan society\b/gi;
const FLUORIDE_FREE = /\bfluoride[- ]free\b|\b(?:no|without|free (?:from|of))\s+fluoride\b/i;
const BETTER = /\b(?:safer|better|healthier|gentler|kinder|cleaner|purer)\b/i;
const WHITEN = /\bwhiten\w*|\blighten\w*|\bbleach\w*/i;
const WHITENING_PRODUCT = /\b(?:INCIA )?(?:Natural )?Whitening (?:Roll-On|Deodorant)(?: Deodorant)?(?: for Dark (?:Underarms|Armpits))?(?: 50ml)?/gi;
const PRICE = /£\s?\d/;

function names(entries: CatalogueEntry[]): string {
  return entries.map((e) => e.name).join(", ");
}

/**
 * True when a sentence that names no product is still about the one before it: it
 * refers back ("It is ...", "INCIA developed it ...") and offers no rival for "it".
 * A chain of such sentences keeps the product named at its start.
 */
function borrowsSubject(s: string, about: CatalogueEntry[]): boolean {
  return REFERS_BACK.test(s) && !RIVAL_ANTECEDENT.test(withoutSelf(s, about));
}

/**
 * The sentence without the words that point at the product it is about: a leading "The
 * cream" / "It is a", and "the cream" when "cream" is in that product's name. "The
 * product" and "the formula" stay when a comparison leads into them ("as is the product").
 */
function withoutSelf(s: string, about: CatalogueEntry[]): string {
  return s.replace(OWN_REFERENCE, "").replace(BARE_REFERENCE, (m: string, noun: string, at: number, all: string) => {
    const generic = noun.toLowerCase() === "formula" || noun.toLowerCase() === "product";
    if (generic) return BEFORE_COMPARISON.test(all.slice(0, at)) ? m : " ";
    return about.some((e) => new RegExp(String.raw`\b${noun}\b`, "i").test(e.name)) ? " " : m;
  });
}

/** The sentence with the catalogue names it carries taken out, to look for other products. */
function withoutNames(s: string, own: CatalogueEntry[]): string {
  return own.reduce(
    (t, e) =>
      t.replace(
        new RegExp(
          String.raw`(?:\b(?:the|our|a|an|this|that|incia(?:['’]s)?|natural|kids['’]?|baby)\s+)*(?:${e.pattern.source})(?:\s+(?:gel|cream|stick|roll-on|bar|bottle|tube|jar|pump|formula|lotion|balm|spray|soap|\d+\s*(?:ml|g))\b)*`,
          e.pattern.flags.replace("g", "") + "g",
        ),
        " ",
      ),
    s,
  );
}

/** A second singular product, which competes with the certified one for "it". */
function rivalFor(rest: string): boolean {
  return SECOND_PRODUCT.test(rest) || LINKED_PRODUCT.test(rest);
}

/**
 * Plurals and whole ranges beside the certified product. A clause that certifies them on its
 * own, with no product named and no "it", is a separate statement: "Many INCIA products are
 * COSMOS certified, and the shampoo is COSMOS Natural certified".
 */
function otherProducts(s: string, about: CatalogueEntry[]): boolean {
  return s.split(CLAUSE_BREAK).some((clause) => {
    const own = namedEntries(clause);
    if (!OTHER_PRODUCTS.test(withoutSelf(withoutNames(clause, own), own.length > 0 ? own : about))) return false;
    return own.length > 0 || REFERS_BACK.test(clause) || !(ORGANIC.test(clause) || COSMOS.test(clause));
  });
}

interface Subject {
  /** Products the vegan and banned-word rules read, borrowed along a pronoun chain. */
  named: CatalogueEntry[];
  /** Products the organic and COSMOS rules may accept. */
  certified: CatalogueEntry[];
  /** The sentence also brings in a product the catalogue cannot name. */
  rival: boolean;
  /** The certificate an elliptical sentence ("The balm is too.") carries over. */
  carried: string | null;
}

/**
 * Product-aware certificate, vegan and per-product wording (Ferhat, 13 Dec 2026).
 * The vegan and banned-word rules read the product a pronoun chain carries, so a
 * pronoun cannot hide a wrong claim. A certificate is the one claim a borrowed
 * product could make pass, so it only crosses a sentence in the BORROWED_CERTIFICATE
 * shape, and never sits beside a product the catalogue cannot name.
 */
function productRules(s: string, { named, certified, rival, carried }: Subject, out: Failure[]): void {
  const products = certified.filter((e) => e.set !== true);
  const sets = certified.filter((e) => e.set === true);
  const claim = carried === null ? s : `${s} (${carried})`;
  const definition = certified.length === 0 && COSMOS_DEFINITION.test(claim);
  const mixed = rival && products.length > 0;

  // "Organic" only about the two COSMOS Organic products, and only when the sentence names them.
  const org = ORGANIC.exec(claim);
  if (org && !definition && (products.length === 0 || products.some((e) => e.cosmos !== "organic") || sets.length > 0 || mixed)) {
    out.push(fail("claim:certified-organic", s, `"${org[0]}": only the Natural Deodorant for Sensitive Skin and the Natural Foaming Hand Soap for Kids are COSMOS Organic; name the product in the same sentence, with no other product in it`));
  }

  const cos = COSMOS.exec(claim);
  if (cos) {
    const level = cos[1]?.toLowerCase() as "natural" | "organic" | undefined;
    const wrong = products.filter((e) => e.cosmos === null || (level !== undefined && e.cosmos !== level));
    if (mixed && wrong.length === 0 && sets.length === 0) {
      out.push(fail("claim:cosmos-unlisted-product", s, `"${cos[0]}" in a sentence that also brings in another product: give the certified product its own sentence`));
    } else if (wrong.length > 0 || sets.length > 0) {
      out.push(fail("claim:cosmos-unlisted-product", s, `"${cos[0]}" next to ${names([...wrong, ...sets])}: only the products in the certificate list may be tied to COSMOS by name; for the rest say "Many INCIA products are COSMOS certified by ETKO."`));
    } else if (level !== undefined && products.length === 0 && !definition) {
      out.push(fail("claim:cosmos-unlisted-product", s, `"${cos[0]}" without a named product: name the certified product, or use the general line "Many INCIA products are COSMOS certified by ETKO."`));
    }
  }

  const unSociety = s.replace(VEGAN_SOCIETY, "");
  if (VEGAN.test(unSociety) && !NOT_VEGAN.test(unSociety)) {
    const notVegan = named.filter((e) => !e.vegan);
    if (notVegan.length > 0) {
      const why = notVegan.some((e) => e.beeswax) ? "contains beeswax" : "is not listed as vegan";
      out.push(fail("claim:vegan-not-allowed", s, `"vegan" next to ${names(notVegan)}, which ${why}; say cruelty-free where it applies`));
    }
  }

  for (const e of named) {
    const m = e.banned?.pattern.exec(s);
    if (m && e.banned) out.push(fail("product:banned-word", s, `"${m[0]}" about ${e.name}: ${e.banned.message}`));
  }
}

function fail(rule: string, text: string, detail: string): Failure {
  return { check: "rules", rule, text: clip(text), detail, fixable: true };
}

function applyRules(sentences: string[], rules: Rule[], out: Failure[]): void {
  for (const s of sentences) {
    for (const r of rules) {
      const m = r.pattern.exec(r.ignore ? s.replace(r.ignore, "") : s);
      if (m) out.push(fail(r.id, s, `${r.message}: matched "${m[0]}"`));
    }
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The text of a failure that is about the whole draft, not one sentence in it. */
export const WHOLE_DRAFT = "(whole draft)";

/**
 * Rules for a short field (excerpt, meta, alt text): the sentence rules only.
 * The whole-draft requirements, such as the GP sentence, belong to the body.
 */
export function checkFieldRules(text: string): Failure[] {
  return checkRules(text).filter((f) => f.text !== WHOLE_DRAFT);
}

export function checkRules(body: string): Failure[] {
  const out: Failure[] = [];
  const sentences = splitSentences(body);

  applyRules(sentences, HYPE, out);
  applyRules(sentences, GUARANTEE_URGENCY, out);
  applyRules(sentences, STYLE, out);
  applyRules(sentences, BANNED_CLAIMS, out);

  let subject: CatalogueEntry[] = [];
  let certifiable: CatalogueEntry[] = [];
  let lastCertificate: string | null = null;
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

    const own = namedEntries(s);
    subject = own.length > 0 ? own : borrowsSubject(s, subject) ? subject : [];
    // The certificate chain is stricter: any second singular product ends it.
    const rest = withoutSelf(withoutNames(s, own), own.length > 0 ? own : certifiable);
    certifiable = own.length > 0 ? (rivalFor(rest) ? [] : own) : REFERS_BACK.test(s) && !rivalFor(rest) ? certifiable : [];
    const certifies = ORGANIC.test(s) || COSMOS.test(s);
    const carried: string | null = !certifies && ELLIPSIS.test(s) ? lastCertificate : null;
    productRules(
      s,
      {
        named: subject,
        certified: own.length > 0 ? own : carried !== null || BORROWED_CERTIFICATE.test(s) ? certifiable : [],
        rival: rivalFor(rest) || otherProducts(s, own.length > 0 ? own : certifiable),
        carried,
      },
      out,
    );
    lastCertificate = certifies
      ? (COSMOS.exec(s)?.[0] ?? ORGANIC.exec(s)?.[0] ?? null)
      : (carried ?? (ENDS_STATEMENT.test(s) ? null : lastCertificate));

    const fl = FLUORIDE_FREE.exec(s);
    const better = BETTER.exec(s);
    if (fl && better) out.push(fail("claim:fluoride-advantage", s, `"${fl[0]}" with "${better[0]}": being fluoride-free is never presented as an advantage`));

    const wh = WHITEN.exec(s.replace(WHITENING_PRODUCT, ""));
    if (wh) out.push(fail("claim:whitening", s, `"${wh[0]}": say the skin looks more even in tone; only the product name may say Whitening`));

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
    // Prices change; the kit keeps them out of articles. The shipping threshold is the one £ figure.
    if (!ship && PRICE.test(s)) out.push(fail("price:not-allowed", s, "no prices in articles; the product page carries the price"));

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
  const whole = WHOLE_DRAFT;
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
