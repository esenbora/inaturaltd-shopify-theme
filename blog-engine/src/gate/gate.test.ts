import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runGate, type GateResult } from "./cli.js";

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
