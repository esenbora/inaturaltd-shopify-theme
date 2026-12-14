// The product facts a post may use, from the client's blog kit (13 Dec 2026,
// "Ürün kataloğu") and Ferhat's certificate list of the same day. A feature
// that is not in a product's notes does not go into an article.
//
// The writer reads catalogueFile(), the gate checks claims against it, and the
// rules use the name patterns to tie certificate and vegan wording to the
// product a sentence is about.

export type Cosmos = "organic" | "natural" | null;

export interface CatalogueEntry {
  /** Shopify product handles this entry covers. */
  handles: string[];
  name: string;
  /** How prose names the product. */
  pattern: RegExp;
  cosmos: Cosmos;
  /** Only products whose notes say vegan may be called vegan. */
  vegan: boolean;
  beeswax: boolean;
  /** Words never used in a sentence that names this product. */
  banned?: { pattern: RegExp; message: string };
  notes: string;
  /** One line for the product box under the article: no price, no claim beyond the notes. */
  blurb: string;
  /** Sets count only their listed contents; a set as a whole carries no certificate. */
  set?: boolean;
}

export const CATALOGUE: CatalogueEntry[] = [
  {
    handles: ["incia-nipple-cream"],
    name: "INCIA Lanolin-Free Nipple Cream",
    pattern: /\bnipple cream\b/i,
    cosmos: "natural",
    vegan: false,
    beeswax: false,
    banned: { pattern: /\bbeeswax\b|\bwater[- ]free\b/i, message: "two formulas are on sale; beeswax and water-free stay out until the stocked one is confirmed" },
    notes: "Suitable for use while breastfeeding. Lanolin-free. Two formulas exist, so never write vegan, beeswax or water-free about it.",
    blurb: "Lanolin-free nipple cream, suitable for use while breastfeeding.",
  },
  {
    handles: ["incia-preventive-and-natural-diaper-rash-gel"],
    name: "INCIA Diaper Rash Gel",
    pattern: /\b(?:diaper|nappy) rash gel\b/i,
    cosmos: null,
    vegan: false,
    beeswax: true,
    banned: { pattern: /\bfragrance[- ]free\b|\bunscented\b|\bno fragrance\b/i, message: "the gel has a light plant scent; it is not fragrance-free" },
    notes: "Helps protect against nappy rash. Contains shea butter and beeswax. Light plant scent, not fragrance-free. Not vegan.",
    blurb: "A nappy-change gel with shea butter and beeswax that helps protect against nappy rash.",
  },
  {
    handles: ["incia-natural-baby-oil"],
    name: "INCIA Natural Baby Oil",
    pattern: /\bbaby oil\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    banned: { pattern: /\bfragrance[- ]free\b|\bunscented\b|\bno fragrance\b/i, message: "the baby oil contains fragrance" },
    notes: "A blend of cold-pressed oils for massage, bath time and hair. Contains fragrance.",
    blurb: "A blend of cold-pressed oils for baby massage, bath time and hair.",
  },
  {
    handles: ["incia-stretch-mark-gel-cream-75ml"],
    name: "INCIA Stretch Mark Gel Cream 75ml",
    pattern: /\bstretch[- ]mark (?:gel|cream)\b/i,
    cosmos: "natural",
    vegan: false,
    beeswax: false,
    notes: "For use in pregnancy. Helps keep skin hydrated and supple. Never say it prevents or removes stretch marks.",
    blurb: "A gel cream for pregnancy that helps keep changing skin hydrated and supple.",
  },
  {
    handles: ["incia-natural-sunscreen-for-face-spf50"],
    name: "INCIA Natural Sunscreen for Face SPF50",
    pattern: /\bsunscreen for (?:the )?face\b|\bface (?:spf|sunscreen)\b|\bfacial sunscreen\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    notes: "For adult faces. Non-nano titanium dioxide and hyaluronic acid. SPF50. Reapply at least every 2 hours. Not for a baby article.",
    blurb: "An SPF50 mineral sunscreen for adult faces, with non-nano titanium dioxide and hyaluronic acid.",
  },
  {
    handles: ["incia-natural-sunscreen-for-baby-and-child-spf50"],
    name: "INCIA Natural Sunscreen for Baby and Child SPF50 50ml",
    pattern: /\bsunscreen for babies? and child(?:ren)?\b|\bbaby (?:and|&) child(?:ren)? sunscreen\b|\bbaby sunscreen\b/i,
    cosmos: "natural",
    vegan: false,
    beeswax: false,
    notes: "For babies and children. Mineral filters, UVA and UVB protection. SPF50. Reapply at least every 2 hours. Never call it organic.",
    blurb: "An SPF50 mineral sunscreen for babies and children, with UVA and UVB protection.",
  },
  {
    handles: ["incia-natural-sunscreen-lotion-for-all-family"],
    name: "INCIA Natural Sunscreen Lotion for All Family",
    pattern: /\bsunscreen lotion\b|\bfamily sunscreen\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    notes: "Body sunscreen for the whole family. SPF 50+. Natural fragrance. Reapply at least every 2 hours.",
    blurb: "An SPF 50+ body sunscreen lotion for the whole family.",
  },
  {
    handles: ["incia-sunscreen-stick-spf-50-with-mineral-filters"],
    name: "INCIA Sunscreen Stick SPF 50+ With Mineral Filters",
    pattern: /\bsunscreen stick\b|\bspf ?50\+? stick\b|\bsun stick\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    notes: "Non-nano zinc oxide and titanium dioxide. For face, ears and nose, and for topping up over the day. SPF 50+. Reapply at least every 2 hours.",
    blurb: "An SPF 50+ mineral stick for faces, ears and noses, easy to carry for top-ups.",
  },
  {
    handles: ["incia-cream-for-dry-skin-and-eczema"],
    name: "INCIA Nourishing and Hydrating Gel for Dry Skin",
    pattern: /\bnourishing (?:and|&) hydrating gel\b|\bnourishing gel\b/i,
    cosmos: null,
    vegan: true,
    beeswax: false,
    banned: { pattern: /\bbeeswax\b|\bwater[- ]free\b|\boily\b/i, message: "new formula: a water-based cream without beeswax" },
    notes: "New formula: a water-based cream with no beeswax, vegan. For dry, sensitive and eczema-prone skin; can be used on babies and several times a day. Never write beeswax, water-free or oily texture. The word eczema in its web address gives no right to a treatment claim.",
    blurb: "A water-based vegan cream for dry, sensitive and eczema-prone skin, gentle enough for babies.",
  },
  {
    handles: ["incia-cream-for-dry-skin"],
    name: "INCIA Intensive Repair Care Cream for Dry Skin",
    pattern: /\bintensive repair(?: care)? cream\b|\brepair care cream\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    notes: "For very dry, cracked skin on hands, elbows, heels, knees and face.",
    blurb: "A rich cream for very dry skin on hands, elbows, heels, knees and face.",
  },
  {
    handles: ["incia-sos-stick"],
    name: "INCIA SOS Stick",
    pattern: /\bsos stick\b/i,
    cosmos: null,
    vegan: false,
    beeswax: true,
    notes: "8 cold-pressed oils. For dry patches, skin after bites, small scrapes and lips. Unscented. Not vegan.",
    blurb: "An unscented balm stick with 8 cold-pressed oils for dry patches and lips.",
  },
  {
    handles: ["incia-natural-remedy-for-insect-bites"],
    name: "INCIA Natural Insect Repellent Lotion",
    pattern: /\binsect repellent\b|\brepellent lotion\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    banned: { pattern: /\b(?:sooth\w*|treat\w*|reliev\w*|heal\w*|itch\w*|after[- ]bite)\b/i, message: "a repellent: it helps keep midges and mosquitoes away and is not an after-bite product" },
    notes: "A repellent lotion with lemon eucalyptus and no DEET. Helps keep midges and mosquitoes away. It is not an after-bite product.",
    blurb: "A lemon eucalyptus repellent lotion without DEET that helps keep midges and mosquitoes away.",
  },
  {
    handles: ["incia-foaming-facial-cleanser"],
    name: "INCIA Foaming Facial Cleanser",
    pattern: /\b(?:foaming )?facial cleanser\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    notes: "No SLS or SLES.",
    blurb: "A foaming facial cleanser made without SLS or SLES.",
  },
  {
    handles: ["incia-eyelash-serum-for-eyelashes-and-eyebrows"],
    name: "INCIA Eyelash Serum for Eyelashes and Eyebrows",
    pattern: /\b(?:eye)?lash (?:and (?:eye)?brow )?serum\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    notes: "Castor oil. For fuller-looking lashes and brows; never a growth claim.",
    blurb: "A castor oil serum for fuller-looking lashes and brows.",
  },
  {
    handles: ["incia-natural-easy-combing-spray"],
    name: "INCIA Natural Easy Combing Spray",
    pattern: /\b(?:easy )?combing spray\b|\bdetangling spray\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    notes: "Leave-in. No silicone and no alcohol.",
    blurb: "A leave-in combing spray made without silicone or alcohol.",
  },
  {
    handles: ["incia-natural-herbal-shampoo"],
    name: "INCIA Natural Herbal Shampoo 275ml",
    pattern: /\bherbal shampoo\b/i,
    cosmos: null,
    vegan: true,
    beeswax: false,
    notes: "8 herbal extracts. Vegan. Never a hair loss claim.",
    blurb: "A vegan shampoo with 8 herbal extracts.",
  },
  {
    handles: ["incia-natural-hair-serum"],
    name: "INCIA Natural Hair Serum",
    pattern: /\bhair serum\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    notes: "10 plant oils. For a glossy look.",
    blurb: "A serum of 10 plant oils for a glossy look.",
  },
  {
    handles: ["incia-natural-baby-kids-shampoo-without-sulfates-and-parabens"],
    name: "INCIA Natural Baby & Kids Shampoo",
    pattern: /\bbaby (?:and|&) kids'? shampoo\b|\bkids'? shampoo\b/i,
    cosmos: "natural",
    vegan: false,
    beeswax: false,
    // "It is not tear-free." is the warning the notes ask for, not the banned claim. Only
    // that plain statement passes: "Who says it is not tear-free?" still says it is.
    banned: {
      pattern:
        /(?<=^(?!\W*(?:it|this shampoo|the\s+(?:[\w&'’-]+\s+){0,6}shampoo)\s+(?:is\s+not|isn['’]t)\s+tear[\s‐-―-]?free(?:\s*[,;.!]|\s*$|\s+(?:so|and|but)\b))[\s\S]*)(?:\btear[\s‐-―-]?free\b|\bno\s+more\s+tears\b)/i,
      message: "the shampoo is not tear-free",
    },
    notes: "A gel shampoo with no sulphates and no parabens; also works as a body wash. Not tear-free.",
    blurb: "A gel shampoo and body wash for babies and children, made without sulphates or parabens.",
  },
  {
    handles: ["incia-lip-balm-bergamot-lemon", "incia-lip-balm-coconut", "incia-lip-balm-cinnamon", "incia-lip-balm-orange"],
    name: "INCIA Lip Balm (Bergamot & Lemon, Coconut, Cinnamon, Orange)",
    pattern: /\blip balms?\b/i,
    cosmos: null,
    vegan: false,
    beeswax: true,
    notes: "For adults. Contains beeswax, so never vegan. No paraffin and no synthetic colourants.",
    blurb: "A beeswax lip balm made without paraffin or synthetic colourants.",
  },
  {
    handles: ["incia-kids-lip-balm-lemon", "incia-kids-lip-balm-orange", "incia-kids-lip-balm-strawberry"],
    name: "INCIA Kids Lip Balm (Lemon, Orange, Strawberry)",
    pattern: /\bkids'? lip balms?\b/i,
    cosmos: null,
    vegan: false,
    beeswax: true,
    notes: "For children. Contains beeswax, so never vegan. No artificial fragrance and no artificial colour.",
    blurb: "A beeswax lip balm for children, made without artificial fragrance or colour.",
  },
  {
    handles: ["incia-natural-deodorant-for-sensitive-skin"],
    name: "INCIA Natural Deodorant for Sensitive Skin",
    pattern: /\bdeodorant for sensitive skin\b|\bsensitive(?:[- ]skin)? deodorant\b/i,
    cosmos: "organic",
    vegan: false,
    beeswax: false,
    notes: "COSMOS Organic certified (ETKO). Aloe vera and potassium alum; free from synthetic aluminium chlorohydrate. Suitable for use during pregnancy and breastfeeding. Say cruelty-free, never vegan.",
    blurb: "A COSMOS Organic certified deodorant with aloe vera, suitable during pregnancy and breastfeeding.",
  },
  {
    handles: ["incia-natural-deodorant-for-dark-armpits"],
    name: "INCIA Natural Whitening Roll-On Deodorant for Dark Underarms",
    pattern: /\bwhitening (?:roll-on|deodorant)\b|\bdeodorant for dark (?:underarms|armpits)\b/i,
    cosmos: "natural",
    vegan: false,
    beeswax: false,
    notes: "COSMOS Natural certified (ETKO). Liquorice root. Helps the underarm look more even in tone; never whitens or lightens.",
    blurb: "A COSMOS Natural certified roll-on with liquorice root for a more even-looking underarm tone.",
  },
  {
    handles: ["incia-natural-toothpaste"],
    name: "INCIA Natural Toothpaste",
    pattern: /\btoothpaste\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    notes: "No fluoride, SLS or SLES. Being fluoride-free is never presented as an advantage.",
    blurb: "A toothpaste made without fluoride, SLS or SLES.",
  },
  {
    handles: ["incia-feminine-intimate-wash-foam-200ml"],
    name: "INCIA Feminine Intimate Wash Foam 200ml",
    pattern: /\bintimate wash\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    banned: { pattern: /\binternal(?:ly)?\b|\bdouch\w*/i, message: "for external use only" },
    notes: "pH 3.8. External use only.",
    blurb: "A pH 3.8 intimate wash foam for external use.",
  },
  {
    handles: ["incia-natural-foaming-hand-soap-for-kids"],
    name: "INCIA Natural Foaming Hand Soap for Kids 200ml",
    pattern: /\bfoaming hand soap\b|\bhand soap for kids\b/i,
    cosmos: "organic",
    vegan: false,
    beeswax: false,
    notes: "COSMOS Organic certified (ETKO). A plant-based foaming soap, 200ml.",
    blurb: "A COSMOS Organic certified plant-based foaming hand soap for children.",
  },
  {
    handles: ["incia-natural-dishwashing-soap"],
    name: "INCIA Natural Dishwashing Soap",
    pattern: /\bdishwashing soap\b|\bwashing[- ]up liquid\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    notes: "Biodegradable and unscented.",
    blurb: "A biodegradable, unscented dishwashing soap.",
  },
  {
    handles: ["incia-natural-liquid-laundry-liquid-soap"],
    name: "INCIA Natural Baby Laundry Liquid Soap 750ml",
    pattern: /\blaundry (?:liquid|soap)\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    notes: "Coconut soap and lavender oil. No synthetic dye and no synthetic scent. 750ml, about 25 washes.",
    blurb: "A coconut soap laundry liquid with lavender oil and no synthetic dye or scent.",
  },
  {
    handles: ["personalised-baby-towel-bear-100-cotton-newborn-gift-uk"],
    name: "Personalised Baby Towel Bear",
    pattern: /\b(?:baby )?towel bear\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    notes: "Not an INCIA product. A gift. No skincare claims.",
    blurb: "A personalised cotton bear towel for a newborn gift.",
  },
  {
    handles: ["sensitive-dry-skin-rescue-set"],
    name: "Sensitive & Dry Skin Rescue Set",
    pattern: /\brescue set\b/i,
    cosmos: null,
    vegan: false,
    beeswax: true,
    set: true,
    notes: "Contains the Intensive Repair Care Cream, the Nourishing and Hydrating Gel and the SOS Stick.",
    blurb: "The Intensive Repair Care Cream, Nourishing and Hydrating Gel and SOS Stick together.",
  },
  {
    handles: ["baby-bath-time-set"],
    name: "Baby Bath Time Set",
    pattern: /\bbath time set\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    set: true,
    notes: "Contains the Baby & Kids Shampoo, the Natural Baby Oil and the Easy Combing Spray.",
    blurb: "The Baby & Kids Shampoo, Natural Baby Oil and Easy Combing Spray together.",
  },
  {
    handles: ["eczema-prone-skin-wash-care-set"],
    name: "Eczema-Prone Skin Wash & Care Set",
    pattern: /\bwash (?:&|and) care set\b/i,
    cosmos: null,
    vegan: false,
    beeswax: false,
    set: true,
    notes: "Contains the Baby Laundry Liquid Soap, the Baby & Kids Shampoo and the Nourishing and Hydrating Gel.",
    blurb: "The Baby Laundry Liquid Soap, Baby & Kids Shampoo and Nourishing and Hydrating Gel together.",
  },
  {
    handles: ["new-mum-essentials-set"],
    name: "New Mum Essentials Set",
    pattern: /\bnew mum essentials\b/i,
    cosmos: null,
    vegan: false,
    beeswax: true,
    set: true,
    notes: "Contains the Nipple Cream, the Stretch Mark Gel Cream, the Natural Baby Oil and the Diaper Rash Gel.",
    blurb: "The Nipple Cream, Stretch Mark Gel Cream, Natural Baby Oil and Diaper Rash Gel together.",
  },
  {
    handles: ["sun-summer-family-set"],
    name: "Sun & Summer Family Set",
    pattern: /\bsun (?:&|and) summer (?:family )?set\b/i,
    cosmos: null,
    vegan: false,
    beeswax: true,
    set: true,
    notes: "Contains the Sunscreen Lotion for All Family, the Sunscreen Stick, the Insect Repellent Lotion and the SOS Stick.",
    blurb: "The family sunscreen lotion, sunscreen stick, insect repellent lotion and SOS Stick together.",
  },
];

export const COLLECTIONS = [
  "all-products",
  "bestsellers-1",
  "bundles-sets",
  "mom-baby-care",
  "natural-gifts-for-new-mums",
  "sun-care-1",
  "face-care",
  "hair-care",
  "lip-balms",
  "natural-deodorants",
  "personal-care-1",
  "home-care-1",
  "must-haves-1",
] as const;

/** Tags a post may carry (kit, section 6). */
export const ALLOWED_TAGS = [
  "Baby care",
  "Sensitive skin",
  "Sun care",
  "Ingredients",
  "Behind the brand",
  "Natural deodorant",
  "Hair care",
] as const;

/** The deodorant guide is always linked with this anchor, never "aluminium-free". */
export const DEODORANT_GUIDE = {
  handle: "natural-aluminium-free-deodorant-a-uk-guide",
  anchor: "our guide to natural deodorant",
} as const;

export const CERTIFICATIONS_POST = "natural-skincare-certifications-explained";

export function entryForHandle(handle: string): CatalogueEntry | undefined {
  return CATALOGUE.find((e) => e.handles.includes(handle));
}

/** Catalogue entries a sentence names, sets included. */
export function namedEntries(sentence: string): CatalogueEntry[] {
  return CATALOGUE.filter((e) => e.pattern.test(sentence));
}

/** The catalogue as the writer and the claim checker read it. */
export function catalogueFile(): string {
  const rows = CATALOGUE.map((e) => {
    const cert = e.cosmos ? ` COSMOS ${e.cosmos === "organic" ? "Organic" : "Natural"} certified (ETKO).` : "";
    const handles = e.handles.map((h) => `/products/${h}`).join(", ");
    return `- ${e.name} (${handles}).${cert} ${e.notes}`;
  });
  return [
    "# INCIA product catalogue",
    "",
    "A feature that is not listed for a product is not written about it. Only these products may be linked.",
    "",
    ...rows,
    "",
    "The four sun products are not interchangeable: never link the adult face sunscreen from a baby article.",
    "There are two dry skin products: the Intensive Repair Care Cream (very dry, cracked areas) and the Nourishing and Hydrating Gel (several times a day, babies too).",
    "",
    `Collections: ${COLLECTIONS.map((c) => `/collections/${c}`).join(", ")}. Never link /collections/sale.`,
  ].join("\n");
}
