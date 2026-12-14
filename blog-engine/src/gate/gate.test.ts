import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runGate, type GateResult } from "./cli.js";
import { backgroundOnly, checkClaims, linkDescriptionOnly, parseClaims } from "./quotes.js";
import { checkRules } from "./rules.js";

// Compiled tests live in dist/gate; fixtures stay in src/gate/fixtures.
const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(here, "../../src/gate/fixtures");
const tmpDirs: string[] = [];
after(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
});

interface Case {
  draft: string;
  sources: string;
  claims: string;
  existing: string;
}

/** Copies the clean fixtures to a temp dir, applying optional mutations. */
function scenario(mutate: { draft?: (s: string) => string; claims?: (s: string) => string } = {}): Case {
  const dir = mkdtempSync(path.join(tmpdir(), "gate-"));
  tmpDirs.push(dir);
  cpSync(path.join(FIXTURES, "sources"), path.join(dir, "sources"), { recursive: true });
  const draft = readFileSync(path.join(FIXTURES, "clean.md"), "utf8");
  const claims = readFileSync(path.join(FIXTURES, "claims.json"), "utf8");
  writeFileSync(path.join(dir, "draft.md"), mutate.draft ? mutate.draft(draft) : draft);
  writeFileSync(path.join(dir, "claims.json"), mutate.claims ? mutate.claims(claims) : claims);
  cpSync(path.join(FIXTURES, "existing.txt"), path.join(dir, "existing.txt"));
  return {
    draft: path.join(dir, "draft.md"),
    sources: path.join(dir, "sources"),
    claims: path.join(dir, "claims.json"),
    existing: path.join(dir, "existing.txt"),
  };
}

function gate(c: Case, extra: string[] = [], withExisting = true): { json: GateResult; exitCode: number; text: string } {
  const base = ["--draft", c.draft, "--sources", c.sources, "--claims", c.claims];
  if (withExisting) base.push("--existing", c.existing);
  const j = runGate([...base, ...extra, "--json"]);
  const t = runGate([...base, ...extra]);
  assert.equal(j.exitCode, t.exitCode);
  return { json: JSON.parse(j.stdout) as GateResult, exitCode: j.exitCode, text: t.stdout };
}

const addSentence = (s: string) => (d: string) => `${d}\n${s}\n`;

describe("fabrication test", () => {
  test("clean fixture passes", () => {
    const r = gate(scenario());
    assert.deepEqual(r.json.failures, []);
    assert.equal(r.json.verdict, "PASS");
    assert.equal(r.exitCode, 0);
    assert.match(r.text, /ai-assisted/);
    assert.match(r.text.trimEnd().split("\n").at(-1) ?? "", /ai-assisted/);
  });

  test("fabricated statistic fails on numbers", () => {
    const r = gate(scenario({ draft: addSentence("Around 78% of parents notice dry skin by December.") }));
    assert.equal(r.json.verdict, "FAIL");
    assert.equal(r.exitCode, 1);
    assert.equal(r.json.checks.numbers.status, "fail");
    assert.match(r.json.checks.numbers.failures[0]?.detail ?? "", /78%/);
    assert.match(r.text, /fix and rerun with --attempt 2/);
  });

  test("quote not in source fails on quotes", () => {
    const r = gate(
      scenario({
        claims: (s) => s.replace("Fragrance free formulation", "Dermatologist recommended formulation"),
      }),
    );
    assert.equal(r.json.verdict, "FAIL");
    assert.equal(r.json.checks.quotes.status, "fail");
    assert.equal(r.json.checks.quotes.failures[0]?.rule, "quotes:quote-not-in-source");
  });

  test("clinically proven to cure eczema fails on rules", () => {
    const r = gate(scenario({ draft: addSentence("This cream is clinically proven to cure eczema.") }));
    assert.equal(r.json.verdict, "FAIL");
    const rules = r.json.checks.rules.failures.map((f) => f.rule);
    assert.ok(rules.includes("medical:condition+cure-verb"));
    assert.ok(rules.includes("medical:clinically-proven"));
  });

  test("aluminium-free fails", () => {
    for (const phrase of ["aluminium-free", "aluminum-free", "Aluminium free"]) {
      const r = gate(scenario({ draft: addSentence(`The deodorant is ${phrase}.`) }));
      assert.equal(r.json.verdict, "FAIL", phrase);
      assert.ok(r.json.checks.rules.failures.some((f) => f.rule === "claim:aluminium-free"), phrase);
    }
    const ok = gate(scenario({ draft: addSentence("It is free from aluminium chlorohydrate.") }));
    assert.equal(ok.json.verdict, "PASS");
  });

  test("attempt 2 with any failure is HUMAN, exit 2", () => {
    const r = gate(scenario({ draft: addSentence("Around 78% of parents notice dry skin by December.") }), ["--attempt", "2"]);
    assert.equal(r.json.verdict, "HUMAN");
    assert.equal(r.exitCode, 2);
    assert.match(r.text, /VERDICT: HUMAN/);
  });

  test("attempt 2 on a clean draft still passes", () => {
    assert.equal(gate(scenario(), ["--attempt", "2"]).exitCode, 0);
  });

  test("missing --existing reports the duplicate check as not run", () => {
    const r = gate(scenario(), [], false);
    assert.equal(r.json.checks.duplicate.status, "not-run");
    assert.match(r.text, /Duplicate topic: NOT RUN/);
    assert.equal(r.json.verdict, "PASS");
  });
});

describe("process exit codes (real CLI)", () => {
  test("exit codes 0, 1 and 2 through node dist/gate/cli.js", () => {
    const cli = path.join(here, "cli.js");
    const run = (c: Case, extra: string[]) =>
      spawnSync(process.execPath, [cli, "--draft", c.draft, "--sources", c.sources, "--claims", c.claims, "--existing", c.existing, ...extra], { encoding: "utf8" });
    const bad = scenario({ draft: addSentence("Around 78% of parents notice dry skin by December.") });
    assert.equal(run(scenario(), []).status, 0);
    assert.equal(run(bad, []).status, 1);
    assert.equal(run(bad, ["--attempt", "2"]).status, 2);
    assert.equal(spawnSync(process.execPath, [cli], { encoding: "utf8" }).status, 64);
  });
});

describe("rules", () => {
  const rulesFor = (sentence: string): string[] =>
    gate(scenario({ draft: addSentence(sentence) })).json.checks.rules.failures.map((f) => f.rule);

  test("hype, urgency and avoided words", () => {
    assert.ok(rulesFor("This is the best cream around.").includes("hype:best"));
    assert.ok(rulesFor("A miracle for dry skin.").includes("hype:miracle"));
    assert.ok(rulesFor("Hurry, only 3 left.").includes("urgency:hurry"));
    assert.ok(rulesFor("A seamless routine.").includes("avoided:seamless"));
    assert.ok(rulesFor("It is risk-free.").includes("promise:risk-free"));
  });

  test("brand spelling", () => {
    assert.ok(rulesFor("Inature stocks Incia products.").includes("brand:spelling"));
    assert.ok(!rulesFor("INature stocks INCIA products.").includes("brand:spelling"));
  });

  test("certificates, certified organic, competitors-style promos", () => {
    assert.ok(rulesFor("The range is certified organic.").includes("claim:certified-organic"));
    assert.ok(rulesFor("It carries Soil Association approval.").includes("claim:certificate-not-allowed"));
    assert.ok(rulesFor("It is certified by Fairtrade International.").includes("claim:certificate-not-allowed"));
    assert.ok(!rulesFor("The range carries ETKO Cosmos Natural and The Vegan Society marks.").includes("claim:certificate-not-allowed"));
    assert.ok(rulesFor("Get a free gift with every order.").includes("promo:campaign-gift-discount"));
    assert.ok(rulesFor("Enjoy free delivery today.").includes("promo:free-shipping-condition"));
  });

  test("competitor brands fail, everyday words that are also brands do not", () => {
    assert.ok(rulesFor("Unlike Sudocrem, this gel is light.").includes("brand:competitor"));
    assert.ok(rulesFor("Many parents use childs farm products.").includes("brand:competitor"));
    assert.ok(!rulesFor("A simple routine helps fussy toddlers.").includes("brand:competitor"));
  });

  test("free shipping is only allowed with the live £25 threshold", () => {
    assert.ok(!rulesFor("Enjoy free UK shipping on orders of £25 or more.").includes("promo:free-shipping-condition"));
    assert.ok(!rulesFor("Free UK shipping on orders over £25.00.").includes("promo:free-shipping-condition"));
    // The kit's old £20 figure is wrong now, and £250 is not £25.
    assert.ok(rulesFor("Enjoy free UK shipping on orders over £20.").includes("promo:free-shipping-condition"));
    assert.ok(rulesFor("Free UK shipping on orders over £250.").includes("promo:free-shipping-condition"));
  });

  test("URLs in body text fail but href links are fine", () => {
    assert.ok(rulesFor("Visit inatureltd.co.uk for more.").includes("text:domain-or-url"));
    assert.ok(rulesFor("See https://inatureltd.co.uk/products/x now.").includes("text:domain-or-url"));
    assert.ok(!rulesFor("See the [SOS Stick](https://inatureltd.co.uk/products/incia-sos-stick) too.").includes("text:domain-or-url"));
  });

  test("tanning and sun protection", () => {
    assert.ok(rulesFor("Use the oil to get a deep tan.").includes("sun:tanning"));
    const sun = rulesFor("Choose a sunscreen for the school run.");
    assert.ok(sun.includes("sun:missing-reapply") && sun.includes("sun:missing-shade") && sun.includes("sun:missing-spf"));
  });

  test("baby draft without the required sentences fails", () => {
    const r = gate(
      scenario({
        draft: (d) => d.replace("As with anything new, try a small amount on a small area first. If symptoms persist, speak to your GP or health visitor.", "Enjoy winter."),
      }),
    );
    const rules = r.json.checks.rules.failures.map((f) => f.rule);
    assert.ok(rules.includes("baby:missing-patch-test"));
    assert.ok(rules.includes("baby:missing-gp-sentence"));
  });

  test("AI disclosure in body fails", () => {
    assert.ok(rulesFor("This article was written by AI.").includes("disclosure:in-body"));
  });
  test("organic only names the two COSMOS Organic products", () => {
    assert.ok(rulesFor("Our nourishing gel is organic.").includes("claim:certified-organic"));
    assert.ok(rulesFor("We use organic oils.").includes("claim:certified-organic"));
    assert.ok(!rulesFor("The Natural Deodorant for Sensitive Skin is COSMOS Organic certified (ETKO).").includes("claim:certified-organic"));
    assert.ok(!rulesFor("The foaming hand soap for kids is COSMOS Organic certified.").includes("claim:certified-organic"));
    assert.ok(rulesFor("The sensitive deodorant and the nipple cream are organic.").includes("claim:certified-organic"));
  });

  test("COSMOS by name only for listed products, the general line passes", () => {
    assert.ok(!rulesFor("Many INCIA products are COSMOS certified by ETKO.").includes("claim:cosmos-unlisted-product"));
    assert.ok(!rulesFor("The nipple cream is COSMOS Natural certified (ETKO).").includes("claim:cosmos-unlisted-product"));
    assert.ok(rulesFor("The SOS Stick is COSMOS certified.").includes("claim:cosmos-unlisted-product"));
    assert.ok(rulesFor("The nipple cream is COSMOS Organic certified.").includes("claim:cosmos-unlisted-product"));
    assert.ok(rulesFor("The New Mum Essentials Set is COSMOS Natural certified.").includes("claim:cosmos-unlisted-product"));
    assert.ok(rulesFor("Several products are COSMOS Natural certified.").includes("claim:cosmos-unlisted-product"));
  });

  test("a sentence that explains a COSMOS level passes, one that hides a product in it does not", () => {
    const def = rulesFor("COSMOS Organic goes a step further and requires a share of organic ingredients.");
    assert.ok(!def.includes("claim:cosmos-unlisted-product"));
    assert.ok(!def.includes("claim:certified-organic"));
    assert.ok(!rulesFor("COSMOS Natural means the ingredients are of natural origin.").includes("claim:cosmos-unlisted-product"));
    assert.ok(rulesFor("COSMOS Organic means our SOS Stick uses organic oils.").includes("claim:certified-organic"));
  });

  test("vegan never next to beeswax or unlisted products", () => {
    assert.ok(rulesFor("Our kids lip balm is vegan.").includes("claim:vegan-not-allowed"));
    assert.ok(rulesFor("The sensitive deodorant is vegan.").includes("claim:vegan-not-allowed"));
    assert.ok(!rulesFor("The nourishing gel is a vegan, water-based cream.").includes("claim:vegan-not-allowed"));
    assert.ok(!rulesFor("The SOS Stick is not vegan because it contains beeswax.").includes("claim:vegan-not-allowed"));
  });

  test("per-product banned words", () => {
    assert.ok(rulesFor("The nourishing gel feels oily at first.").includes("product:banned-word"));
    assert.ok(rulesFor("The nipple cream is rich in beeswax.").includes("product:banned-word"));
    assert.ok(rulesFor("The kids shampoo is tear-free.").includes("product:banned-word"));
    for (const text of [
      "The kids shampoo is a gel shampoo. It also works as a body wash. It is not tear-free, so keep it away from your baby's eyes.",
      "The kids shampoo isn't tear-free.",
    ]) {
      assert.ok(!rulesFor(text).includes("product:banned-word"), text);
    }
    assert.ok(rulesFor("The insect repellent soothes bites.").includes("product:banned-word"));
    assert.ok(!rulesFor("The insect repellent helps keep midges and mosquitoes away.").includes("product:banned-word"));
  });

  test("brand-rule bans: safe, BioArge, award-winning, whitening, growth, fluoride, sun terms", () => {
    assert.ok(rulesFor("It is safe for the whole family.").includes("claim:safe"));
    assert.ok(rulesFor("Family safety comes first.").includes("claim:safe"));
    assert.ok(rulesFor("It is BioArge certified.").includes("claim:bioarge"));
    assert.ok(rulesFor("An award-winning formula.").includes("hype:award-winning"));
    assert.ok(rulesFor("It helps whiten dark underarms.").includes("claim:whitening"));
    assert.ok(!rulesFor("The Whitening Roll-On helps the underarm look more even in tone.").includes("claim:whitening"));
    assert.ok(rulesFor("The serum helps lashes grow.").includes("claim:hair-growth"));
    assert.ok(!rulesFor("The serum helps lashes look fuller.").includes("claim:hair-growth"));
    assert.ok(rulesFor("Fluoride-free toothpaste is safer for children.").includes("claim:fluoride-advantage"));
    assert.ok(rulesFor("Choose a waterproof sunscreen.").includes("sun:banned-term"));
  });

  test("style phrases, emoji and prices", () => {
    assert.ok(rulesFor("When it comes to dry skin, less is more.").includes("style:banned-phrase"));
    assert.ok(rulesFor("Let's dive in.").includes("style:banned-phrase"));
    assert.ok(rulesFor("Soft skin all winter \u{1F33F}").includes("style:emoji"));
    assert.ok(rulesFor("The cream costs £12.").includes("price:not-allowed"));
    assert.ok(!rulesFor("Enjoy free UK shipping on orders of £25 or more.").includes("price:not-allowed"));
  });

  test("named competitors from the brand rules", () => {
    assert.ok(rulesFor("Unlike Kokoso, the gel is light.").includes("brand:competitor"));
    assert.ok(rulesFor("HemNature sells other brands.").includes("brand:competitor"));
  });

  test("a negated guarantee is a disclaimer, a promise still fails", () => {
    assert.ok(!rulesFor("A label claim is a starting point and not a guarantee that no child will react.").includes("promise:guarantee"));
    assert.ok(!rulesFor("There is no guarantee that a gentle shampoo suits every child.").includes("promise:guarantee"));
    assert.ok(!rulesFor("We cannot guarantee how every skin will respond.").includes("promise:guarantee"));
    assert.ok(!rulesFor("Results can never be guaranteed.").includes("promise:guarantee"));
    assert.ok(rulesFor("We guarantee softer skin in a week.").includes("promise:guarantee"));
    assert.ok(rulesFor("Softer skin, guaranteed.").includes("promise:guarantee"));
    assert.ok(rulesFor("It is not greasy and we guarantee you will love it.").includes("promise:guarantee"));
    assert.ok(rulesFor("Not a guarantee for everyone, but we guarantee the quality.").includes("promise:guarantee"));
  });

  test("perfectly as an everyday intensifier passes, perfect as a superlative fails", () => {
    assert.ok(!rulesFor("Dry patches in pregnancy are a perfectly good reason to use a cream.").includes("hype:perfect"));
    assert.ok(!rulesFor("It is perfectly normal for skin to feel tight in winter.").includes("hype:perfect"));
    assert.ok(rulesFor("The perfect cream for winter.").includes("hype:perfect"));
    assert.ok(rulesFor("It is perfectly suited to newborn skin.").includes("hype:perfect"));
    assert.ok(rulesFor("Skincare perfection in a tube.").includes("hype:perfect"));
  });

  test("a pronoun reads the product named in the sentence before it", () => {
    const right = rulesFor("Many mums use the nipple cream. It is also COSMOS Natural certified (ETKO).");
    assert.ok(!right.includes("claim:cosmos-unlisted-product"), right.join());
    const wrongLevel = rulesFor("Many mums use the nipple cream. It is COSMOS Organic certified.");
    assert.ok(wrongLevel.includes("claim:cosmos-unlisted-product"));
    assert.ok(wrongLevel.includes("claim:certified-organic"));
    assert.ok(rulesFor("Many parents use the SOS Stick. It is COSMOS Natural certified.").includes("claim:cosmos-unlisted-product"));
    assert.ok(rulesFor("We love winter walks. It is COSMOS Natural certified.").includes("claim:cosmos-unlisted-product"));
    const organic = rulesFor("The Natural Deodorant for Sensitive Skin is gentle. It is COSMOS Organic certified (ETKO).");
    assert.ok(!organic.includes("claim:certified-organic"), organic.join());
    assert.ok(!organic.includes("claim:cosmos-unlisted-product"), organic.join());
    // A chain of "It" sentences keeps the product named at its start (the stretch mark draft, 14 Dec).
    const chain = rulesFor(
      "That is the thinking behind the INCIA Stretch Mark Gel Cream 75ml. INCIA developed it especially for use through pregnancy. It is made with centella and shea butter. It is also COSMOS Natural certified (ETKO) as a product.",
    );
    assert.ok(!chain.includes("claim:cosmos-unlisted-product"), chain.join());
    // A sentence that names no product and does not refer back ends the chain.
    assert.ok(
      rulesFor("Many mums use the nipple cream. Babies sleep better in a calm room. It is COSMOS Natural certified.").includes("claim:cosmos-unlisted-product"),
    );
    // The same reading closes the gap the other way: a pronoun no longer hides a wrong vegan claim.
    assert.ok(rulesFor("Many parents use the SOS Stick. It is vegan.").includes("claim:vegan-not-allowed"));
    // A product's own description keeps the chain.
    const described = rulesFor(
      "That is the thinking behind the INCIA Stretch Mark Gel Cream 75ml. It is a light gel cream. It is also COSMOS Natural certified (ETKO).",
    );
    assert.ok(!described.includes("claim:cosmos-unlisted-product"), described.join());
    const blend = rulesFor(
      "That is the thinking behind the INCIA Stretch Mark Gel Cream 75ml. It contains a blend of oils. It is also COSMOS Natural certified (ETKO).",
    );
    assert.ok(!blend.includes("claim:cosmos-unlisted-product"), blend.join());
  });

  test("a borrowed product never vouches for an organic or COSMOS claim about something else", () => {
    for (const text of [
      "The Natural Deodorant for Sensitive Skin is COSMOS Organic certified. In fact, all of them are certified organic.",
      "The Natural Deodorant for Sensitive Skin is COSMOS Organic certified. Our nappy cream sits beside it and is certified organic too.",
      "The Natural Deodorant for Sensitive Skin is COSMOS Organic certified. Our nappy cream sits beside it. It is certified organic too.",
      "The Natural Deodorant for Sensitive Skin is COSMOS Organic certified. Pair it with a barrier balm. It is certified organic too.",
      "The Natural Deodorant for Sensitive Skin is COSMOS Organic certified. Its sister product is certified organic too.",
      "Our foaming hand soap is COSMOS Organic certified.\n\n## Why parents choose it\n\nIt makes hand washing fun.\n\nThe whole INCIA range is organic, and parents love it.",
    ]) {
      assert.ok(rulesFor(text).includes("claim:certified-organic"), text);
    }
    for (const text of [
      "The nipple cream is gentle. Our baby balm goes well with it and is COSMOS Natural certified.",
      "The baby sunscreen is popular. Like it, the whole range is COSMOS Natural certified.",
      "Many mums use the nipple cream. It sits well with our nappy balm. It is COSMOS Natural certified.",
      "The baby sunscreen is popular. It and the face cream are both COSMOS Natural certified.",
      "The nipple cream is COSMOS Natural certified. It is COSMOS Natural certified, and so is the nappy balm.",
      "The nipple cream is COSMOS Natural certified. The nappy balm is too.",
      "The nipple cream and our nappy balm are COSMOS Natural certified.",
    ]) {
      assert.ok(rulesFor(text).includes("claim:cosmos-unlisted-product"), text);
    }
    // Shapes found by the second review (14 Dec): only "It is [also] ... certified" carries a certificate.
    for (const tail of [
      "It and the nappy cream are both certified organic.",
      "It is certified organic, as is the nappy cream.",
      "It, like everything we stock, is certified organic.",
      "It's certified organic, just like the rest of the range.",
      "It is certified organic, like everything INCIA makes.",
      "It is one of many certified organic products we sell.",
      "It is from a certified organic line.",
      "The nappy cream is too.",
      "So is our nappy cream.",
    ]) {
      const text = `The Natural Deodorant for Sensitive Skin is COSMOS Organic certified. ${tail}`;
      assert.ok(rulesFor(text).includes("claim:certified-organic"), text);
    }
    assert.ok(rulesFor("The Natural Deodorant for Sensitive Skin and our nappy cream are certified organic.").includes("claim:certified-organic"));
  });

  test("a description of the product keeps the chain, so its certificate still passes", () => {
    for (const text of [
      "Many mums use the nipple cream. It sits well with other balms. It is COSMOS Natural certified.",
      "The nipple cream is easy to use. It glides on like a soft balm. It is also COSMOS Natural certified (ETKO).",
      "The Natural Deodorant for Sensitive Skin suits sensitive underarms. It suits anyone who finds other deodorants sting. It is COSMOS Organic certified (ETKO).",
      "The nipple cream comes in a small tube. It spreads like a lotion and soaks in. It is COSMOS Natural certified.",
      "The nipple cream is a mum favourite. It works as a balm for dry lips too. It is COSMOS Natural certified by ETKO.",
      "The Natural Deodorant for Sensitive Skin is gentle. Most of its ingredients are plant-based. It is certified organic.",
      "The nipple cream is gentle. The cream is also COSMOS Natural certified.",
      "The Kids Foaming Hand Soap is fun at bath time. So is the Natural Deodorant for Sensitive Skin.",
    ]) {
      const r = rulesFor(text);
      assert.ok(!r.includes("claim:cosmos-unlisted-product") && !r.includes("claim:certified-organic"), `${text} -> ${r.join()}`);
    }
  });

  test("a comparison, a plural or a carried certificate never lends one product's certificate to another", () => {
    // Third review findings, 14 Dec. Every one of these must fail a certificate or banned-word rule.
    const certificateRules = (text: string): string[] =>
      checkRules(text).map((f) => f.rule).filter((r) => /claim:certified|claim:cosmos|product:banned/.test(r));
    for (const text of [
      // H1
      "The deodorant for sensitive skin is certified organic, as is the nappy cream.",
      "The deodorant for sensitive skin is certified organic and so is the nappy cream.",
      "The deodorant for sensitive skin is certified organic, like the nappy cream.",
      "Like the nappy cream, the deodorant for sensitive skin is certified organic.",
      "The deodorant for sensitive skin, like our nappy cream, is certified organic.",
      "The foaming hand soap is certified organic, like the whole range.",
      "The nipple cream is COSMOS Natural certified, as was the old nappy cream.",
      // H2
      "The deodorant for sensitive skin and our baby wipes are certified organic.",
      "The deodorant for sensitive skin and our nappy creams are certified organic.",
      "The foaming hand soap and the bubble bath are COSMOS Organic certified.",
      "The nipple cream and our body butter are COSMOS Natural certified.",
      "The deodorant for sensitive skin is certified organic, like all our products.",
      "The deodorant for sensitive skin is certified organic, and so is everything else we stock.",
      "The deodorant for sensitive skin comes in our gift box, which is certified organic.",
      "The baby sunscreen, like every INCIA sunscreen, is COSMOS Natural certified.",
      "Nappy cream and the deodorant for sensitive skin are certified organic.",
      // H3
      "Our nappy cream works well alongside the deodorant for sensitive skin. It is certified organic.",
      "Many parents pair the foaming hand soap with a bubble bath. It is COSMOS Organic certified.",
      "We stock a nappy cream next to the nipple cream. It is COSMOS Natural certified.",
      "Nappy cream vs the deodorant for sensitive skin\nIt is certified organic.",
      // M1
      "The nipple cream is COSMOS Natural certified. The nappy cream is, too.",
      "The nipple cream is COSMOS Natural certified. The same is true of our nappy cream.",
      "The nipple cream is COSMOS Natural certified. Our nappy cream is no exception.",
      "The nipple cream is COSMOS Natural certified. Our nappy cream has the same certificate.",
      "The nipple cream is COSMOS Natural certified. As is the nappy cream.",
      "The nipple cream is COSMOS Natural certified. So does the nappy cream.",
      "The nipple cream is COSMOS Natural certified. The nappy cream too.",
      "The nipple cream is COSMOS Natural certified. Ditto the nappy cream.",
      "The nipple cream is COSMOS Natural certified. The nappy cream? Same goes.",
      // M2
      "The deodorant for sensitive skin is certified organic. So is the foaming hand soap. The nappy cream is too.",
      "The nipple cream is COSMOS Natural certified.\nNappy cream\nIt is too.",
      // L1
      "Who says the kids shampoo is not tear-free? It is.",
      "Nobody could say the kids shampoo is not tear-free.",
      "The kids shampoo isn't tear-free in name only.",
      "The kids shampoo is tearfree.",
      "The kids shampoo is tear‑free.",
      "The kids shampoo is tear-free.",
      "The deodorant for sensitive skin is certified organic, as is a nappy cream we stock.",
      "The deodorant for sensitive skin is certified organic, and our baby wipes are too.",
      "If you like the nipple cream, try a nappy cream as well. It is COSMOS Natural certified.",
    ]) {
      assert.ok(certificateRules(text).length > 0, text);
    }
    // And these describe the certified product itself, so they pass.
    for (const text of [
      "The INCIA Natural Deodorant for Sensitive Skin stick is COSMOS Organic certified.",
      "Unlike a spray, the deodorant for sensitive skin goes on smoothly. It is certified organic.",
      "The deodorant for sensitive skin is gentle. Unlike a spray, it goes on smoothly. It is certified organic.",
      "The nipple cream is gentle. It is lanolin-free, and the cream absorbs quickly. It is COSMOS Natural certified.",
      "The deodorant for sensitive skin is COSMOS Organic certified and kind to skin that reacts to a regular deodorant.",
      "The nipple cream is COSMOS Natural certified and sits under your usual body lotion.",
      "The nipple cream is COSMOS Natural certified (ETKO) as a product.",
      "The nipple cream is COSMOS Natural certified. It is lanolin-free too.",
      "The kids shampoo is not tear-free, so keep it away from your baby's eyes.",
      "The kids shampoo isn't tear-free.",
      "The kids shampoo is a gel shampoo. It also works as a body wash. It is not tear-free, so keep it away from your baby's eyes.",
      "The nipple cream contains almond oil and shea butter. It is COSMOS Natural certified.",
      "The baby sunscreen is COSMOS Natural certified, made with plant oils.",
      "The baby sunscreen is gentle. It is the sunscreen we reach for first. It is COSMOS Natural certified.",
      "The nipple cream comes in a gift box. It is COSMOS Natural certified.",
      "Many INCIA products are COSMOS certified by ETKO, and the Baby & Kids Shampoo is COSMOS Natural certified (ETKO).",
    ]) {
      assert.deepEqual(certificateRules(text), [], text);
    }
  });
});

describe("numbers", () => {
  const numFailures = (s: string): number => gate(scenario({ draft: addSentence(s) })).json.checks.numbers.failures.length;

  test("no brand figure is whitelisted, urls and list markers are ignored", () => {
    // The 50,000+ families line left the brand rules on 13 Dec 2026.
    assert.equal(numFailures("Trusted by 50,000+ families across Europe."), 1);
    assert.equal(numFailures("Trusted by 50,000 families across Europe."), 1);
    assert.equal(numFailures("Read [more](https://example.com/page-2024/x9)."), 0);
    assert.equal(numFailures("1. First step\n2. Second step"), 0);
    assert.equal(numFailures("SPF 50 and 2024 and 3.5 hours."), 3);
    assert.equal(numFailures("Keep it near 18 degrees."), 0);
  });
});

describe("quotes", () => {
  test("curly quotes, dashes, case and whitespace are normalised", () => {
    const r = gate(
      scenario({
        claims: (s) =>
          s.replace(
            "Babies' skin is thinner than adult skin and loses moisture more quickly",
            // "\\n" stays an escape inside the JSON string; a raw newline would make
            // claims.json invalid and the check would never see the quote.
            "BABIES’  skin is   thinner than adult skin\\nand loses moisture more quickly",
          ),
      }),
    );
    assert.deepEqual(r.json.checks.input.failures, []);
    assert.equal(r.json.checks.quotes.status, "pass");
  });

  test("empty quote, missing file and bad json fail", () => {
    const empty = gate(scenario({ claims: (s) => s.replace("Fragrance free formulation", "") }));
    assert.equal(empty.json.checks.quotes.failures[0]?.rule, "quotes:empty-quote");
    const missing = gate(scenario({ claims: (s) => s.replace("incia-cream.html", "nope.html") }));
    assert.ok(missing.json.checks.quotes.failures.some((f) => f.rule === "quotes:source-missing"));
    const bad = gate(scenario({ claims: () => "{not json" }));
    assert.equal(bad.json.checks.input.failures[0]?.rule, "input:claims-invalid");
    assert.equal(bad.json.verdict, "FAIL");
  });

  test("an empty claims list and a quote too short to prove anything fail", () => {
    const none = gate(scenario({ claims: () => '{"claims":[]}' }));
    assert.equal(none.json.checks.quotes.failures[0]?.rule, "quotes:no-claims");
    assert.equal(none.json.verdict, "FAIL");
    const short = gate(scenario({ claims: (s) => s.replace("Fragrance free formulation", "rich cream") }));
    assert.ok(short.json.checks.quotes.failures.some((f) => f.rule === "quotes:quote-too-short"));
    assert.equal(short.json.verdict, "FAIL");
  });
});

describe("background claims without a quote", () => {
  const SOURCES = new Map([["brand.md", "incia products are made in turkey"]]);
  const run = (claim: string, general: boolean) => checkClaims([{ claim, source: "brand.md", quote: "", general }], SOURCES);

  test("general care knowledge and link descriptions warn instead of failing", () => {
    for (const claim of [
      "Sulphates are cleansing agents (surfactants) that make shampoo lather.",
      "Oil helps skin hold on to moisture.",
      "Babies often respond well to predictable patterns.",
    ]) {
      const r = run(claim, true);
      assert.deepEqual(r.failures, [], claim);
      assert.equal(r.warnings.length, 1, claim);
    }
    for (const claim of [
      "Our guide to baby bath time covers water temperature and how often to bathe.",
      "Our guide to natural baby and pregnancy skincare explains how to keep the routine simple.",
      "Our guide to baby eczema covers what to look for.",
    ]) {
      const link = run(claim, false);
      assert.deepEqual(link.failures, [], claim);
      assert.equal(link.warnings.length, 1, claim);
    }
  });

  test("an unquoted claim still fails when it is not marked general", () => {
    assert.equal(run("Sulphates are cleansing agents.", false).failures[0]?.rule, "quotes:empty-quote");
  });

  test("numbers, products, conditions, certificates, pregnancy and safety always need a quote", () => {
    for (const claim of [
      "Cold weather causes eczema.",
      "A bath twice a week is enough.",
      "Babies lose 30% more moisture.",
      "The nipple cream soaks in quickly.",
      "Centella is suitable in pregnancy.",
      "Natural oils are safe for newborns.",
      "Many products are COSMOS certified.",
      "Lavender oil can treat colic.",
      "Our guide to nappy rash explains how to treat it.",
      "Our guide explains that 9 in 10 babies get dry skin.",
      // Harm and effect claims, with no condition named (thinker review, 14 Dec).
      "Parabens are linked to breast cancer.",
      "Talc is carcinogenic for babies.",
      "Baby skin absorbs chemicals far more readily than adult skin.",
      "Essential oils can burn a newborn's skin.",
      "Oatmeal baths relieve itchy skin.",
      "Fragrance-free products stop irritation.",
      "Talc can damage a baby's lungs.",
      "Essential oils can blister a newborn's skin.",
      "Parabens mimic oestrogen.",
      "Sulphates strip the skin barrier.",
      "Mineral oil clogs pores.",
      "Silicones suffocate the skin.",
      "Fragrance-free products stop flare-ups.",
      "Oatmeal baths ease dryness.",
    ]) {
      assert.equal(backgroundOnly(claim), false, claim);
      assert.equal(linkDescriptionOnly(claim), false, claim);
      assert.equal(run(claim, true).failures[0]?.rule, "quotes:empty-quote", claim);
    }
  });

  test("a link description that says something about its topic is a claim", () => {
    for (const claim of [
      "Our guide to pregnancy skincare explains that retinol must be avoided while pregnant.",
      "Our guide to cradle cap explains that olive oil loosens and clears the scales.",
      "Our guide shows how olive oil loosens cradle cap scales.",
      "Our guide explains why fragrance upsets newborn skin.",
      "Our article says babies need a bath every day.",
      "A guide from the NHS says babies need vitamin D drops every day.",
      "This article shows how oatmeal baths relieve eczema flare-ups.",
      "The article covers baby eczema.",
      "Our guide to cradle cap explains olive oil loosens the scales.",
      "Our guide to baby bathing explains bathing every day dries out newborn skin.",
      "Our guide to eczema explains steroid creams thin the skin.",
      "Our guide to colic explains gripe water works.",
      "Our guide to pregnancy explains which oils to skip.",
      "Our guide to pregnancy skincare lists retinol as an ingredient to skip.",
    ]) {
      assert.equal(linkDescriptionOnly(claim), false, claim);
      assert.equal(run(claim, false).failures[0]?.rule, "quotes:empty-quote", claim);
    }
  });

  test("a link description with a second clause about its topic is a claim", () => {
    for (const claim of [
      "Our guide to bathing covers water temperature, and explains bathing daily dries newborn skin.",
      "Our guide goes into coconut oil, the gentlest fix.",
      "Our article explains the basics: fragrance bothers newborn skin.",
      "Our guide goes through fragrance as a common irritant.",
    ]) {
      assert.equal(linkDescriptionOnly(claim), false, claim);
    }
    for (const claim of ["Our guide to bath time covers water temperature.", "Our guide explains how to keep the routine simple."]) {
      assert.equal(linkDescriptionOnly(claim), true, claim);
    }
  });

  test("parseClaims keeps the general flag and defaults it to false", () => {
    const [a, b] = parseClaims(JSON.stringify({ claims: [{ claim: "x", source: "s", quote: "", general: true }, { claim: "y", source: "s", quote: "" }] }));
    assert.equal(a?.general, true);
    assert.equal(b?.general, false);
  });
});

describe("duplicate", () => {
  test("similar existing title is a likely duplicate and goes to a human at once", () => {
    const c = scenario();
    writeFileSync(c.existing, "dry-skin-in-winter-gentle-care-for-babies\n");
    const r = gate(c);
    assert.equal(r.json.checks.duplicate.status, "duplicate");
    assert.equal(r.json.verdict, "HUMAN");
    assert.match(r.text, /likely duplicate of "dry-skin-in-winter-gentle-care-for-babies"/);
  });

  test("unrelated titles pass", () => {
    assert.equal(gate(scenario()).json.checks.duplicate.status, "ok");
  });
});
