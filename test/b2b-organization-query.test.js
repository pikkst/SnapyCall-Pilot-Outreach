// AI99 B2B workspace — the company-name query contract.
//
// The query decides which of an issuer's index rows a bounded run retrieves, so
// these tests are about what a partner can and cannot cause by typing: that a
// query is normalized the same way every time, that narrowing never widens,
// that nothing but the published name is matched, and that a refused query is
// refused with a code rather than silently becoming a search for everything.
import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_ORGANIZATION_QUERY_LENGTH,
  MAX_ORGANIZATION_QUERY_TOKENS,
  ORGANIZATION_QUERY_REFUSALS,
  ORGANIZATION_QUERY_VERSION,
  normalizeOrganizationQuery,
  organizationQueryComparison,
  organizationQueryMatches,
  organizationQueryPredicate,
} from "../server/b2b/registry-organization-query.ts";
// Imported under distinct names as well, to assert the two sides are literally
// the same function and the same bounds rather than merely equal in behaviour.
import {
  MAX_ORGANIZATION_QUERY_LENGTH as textModuleMaxLength,
  MAX_ORGANIZATION_QUERY_TOKENS as textModuleMaxTokens,
  organizationQueryComparison as textModuleComparison,
  organizationQueryTokens,
} from "../server/b2b/registry-organization-query-text.ts";
import { parseSecEdgarCandidateIndex } from "../server/b2b/registry-sec-edgar.ts";
import { edgarIndexPayload } from "./helpers/b2b-edgar-fixtures.js";

const ok = value => {
  const result = normalizeOrganizationQuery(value);
  assert.equal(result.ok, true, `expected ${JSON.stringify(value)} to normalize`);
  return result.query;
};

test("AI99 b2b query: normalization is deterministic and digest-identified", () => {
  const first = ok("  Fixture   Holdings, Inc. ");
  const second = ok("fixture holdings inc");
  assert.equal(first.queryVersion, ORGANIZATION_QUERY_VERSION);
  // The stored text is what the partner typed, collapsed; the comparison form
  // is folded. Both are kept because they answer different questions.
  assert.equal(first.text, "Fixture Holdings, Inc.");
  assert.equal(first.canonical, "fixture holdings inc");
  assert.deepEqual([...first.tokens], ["fixture", "holdings", "inc"]);
  // Punctuation and case do not make a different search.
  assert.equal(first.queryDigest, second.queryDigest);
  assert.match(first.queryDigest, /^[0-9a-f]{64}$/);
  // Re-normalizing the same input yields the same identity, which is what lets
  // a stored campaign be replayed as the search it was created as.
  assert.equal(ok(first.text).queryDigest, first.queryDigest);
});

test("AI99 b2b query: diacritics fold and punctuation separates rather than joins", () => {
  assert.equal(ok("Ångström Technologies").canonical, "angstrom technologies");
  // "AB-C" must become two tokens, never the single token "abc": joining would
  // make a query match a name it does not actually contain.
  assert.deepEqual([...ok("AB-C").tokens], ["ab", "c"]);
  assert.equal(organizationQueryMatches(ok("AB-C"), "ABC Holdings"), false);
  assert.equal(organizationQueryMatches(ok("angstrom"), "Ångström Technologies"), true);
});

test("AI99 b2b query: a refused query is a coded refusal, never an empty search", () => {
  const refusals = new Set(ORGANIZATION_QUERY_REFUSALS);
  for (const [value, expected] of [
    [null, "QUERY_NOT_TEXT"],
    [undefined, "QUERY_NOT_TEXT"],
    [42, "QUERY_NOT_TEXT"],
    [{ query: "x" }, "QUERY_NOT_TEXT"],
    ["", "QUERY_NOT_TEXT"],
    ["a", "QUERY_TOO_SHORT"],
    // Punctuation only: nothing to compare against a name.
    ["...", "QUERY_NO_USABLE_TOKEN"],
    ["---", "QUERY_NO_USABLE_TOKEN"],
    ["x".repeat(MAX_ORGANIZATION_QUERY_LENGTH + 1), "QUERY_TOO_LONG"],
    ["x".repeat(MAX_ORGANIZATION_QUERY_LENGTH * 5), "QUERY_TOO_LONG"],
    // Markup is not plain text and is refused rather than stripped.
    ["<script>alert(1)</script>", "QUERY_NOT_TEXT"],
    ["bad\u0000null", "QUERY_NOT_TEXT"],
    [Array.from({ length: MAX_ORGANIZATION_QUERY_TOKENS + 1 }, (_, i) => "t" + i).join(" "),
      "QUERY_TOO_MANY_TOKENS"],
  ]) {
    const result = normalizeOrganizationQuery(value);
    assert.equal(result.ok, false, `expected ${JSON.stringify(value)} to be refused`);
    assert.equal(result.refusal, expected, JSON.stringify(value));
    assert.ok(refusals.has(result.refusal));
  }
  // A refusal carries no query object at all, so a caller cannot accidentally
  // proceed with a half-normalized value.
  assert.equal(normalizeOrganizationQuery("").query, undefined);
});

test("AI99 b2b query: matching is conjunctive, so adding a word never widens", () => {
  const broad = ok("fixture");
  const narrow = ok("fixture holdings");
  const narrower = ok("fixture holdings delaware");
  const name = "Fixture Holdings Incorporated";
  assert.equal(organizationQueryMatches(broad, name), true);
  assert.equal(organizationQueryMatches(narrow, name), true);
  // The third word is not in the name, so the narrower query must not match.
  assert.equal(organizationQueryMatches(narrower, name), false);
});

test("AI99 b2b query: a token prefixes a word and never a mid-word substring", () => {
  const query = ok("hold");
  assert.equal(organizationQueryMatches(query, "Fixture Holdings Incorporated"), true);
  // "hold" appears inside "Stronghold" but does not begin a word there. A
  // substring match would return organizations a partner did not ask for.
  assert.equal(organizationQueryMatches(query, "Stronghold Capital"), false);
  // Token order in the query is irrelevant; presence is what is tested.
  assert.equal(organizationQueryMatches(ok("holdings fixture"),
    "Fixture Holdings Incorporated"), true);
});

test("AI99 b2b query: an unusable or oversized candidate name cannot match", () => {
  const query = ok("fixture");
  for (const name of [
    null, undefined, 42, "", "   ",
    "Fixture <b>Holdings</b>",
    "Fixture\u0000Holdings",
    "Fixture ".repeat(60),
  ]) {
    assert.equal(organizationQueryMatches(query, name), false,
      `expected ${JSON.stringify(name)} not to match`);
  }
  // A malformed query object is refused rather than treated as "match all".
  assert.equal(organizationQueryMatches(null, "Fixture Holdings"), false);
  assert.equal(organizationQueryMatches({ tokens: [] }, "Fixture Holdings"), false);
  assert.equal(organizationQueryMatches({}, "Fixture Holdings"), false);
});

test("AI99 b2b query: the index narrows to matches and counts them separately", () => {
  const index = edgarIndexPayload([
    { cik_str: 9999000001, ticker: "FIXT", title: "Fixture Holdings Incorporated" },
    { cik_str: 9999000002, ticker: "FIXB", title: "Second Fixture Company" },
    { cik_str: 9999000003, ticker: "OTHR", title: "Unrelated Industrials" },
  ]);
  const unfiltered = parseSecEdgarCandidateIndex(index, 10);
  assert.equal(unfiltered.candidates.length, 3);
  assert.equal(unfiltered.filtered, 0);

  const narrowed = parseSecEdgarCandidateIndex(index, 10, {
    selects: organizationQueryPredicate(ok("fixture")),
  });
  assert.deepEqual(narrowed.candidates.map(entry => entry.cik),
    ["9999000001", "9999000002"]);
  // The row that simply was not asked for is `filtered`, NOT `skipped`: a
  // narrow search must never be reportable as a degraded index.
  assert.equal(narrowed.filtered, 1);
  assert.equal(narrowed.skipped, 0);

  // A selected row is byte-for-byte the row an unfiltered read produced.
  assert.deepEqual(narrowed.candidates[0], unfiltered.candidates[0]);

  // Narrowing scans past non-matches to fill the ceiling rather than stopping
  // at the first few rows.
  const deep = parseSecEdgarCandidateIndex(edgarIndexPayload([
    ...Array.from({ length: 30 }, (_, i) => ({
      cik_str: 9998000000 + i, ticker: "N" + i, title: "Noise Company " + i,
    })),
    { cik_str: 9999000009, ticker: "FIXT", title: "Fixture Holdings Incorporated" },
  ]), 2, { selects: organizationQueryPredicate(ok("fixture")) });
  assert.deepEqual(deep.candidates.map(entry => entry.cik), ["9999000009"]);
  assert.equal(deep.filtered, 30);
});

test("AI99 b2b query: a predicate that throws selects nothing and breaks nothing", () => {
  const index = edgarIndexPayload();
  const result = parseSecEdgarCandidateIndex(index, 10, {
    selects: () => { throw new Error("predicate failure"); },
  });
  assert.deepEqual([...result.candidates], []);
  assert.equal(result.filtered, 2);
  assert.equal(result.skipped, 0);
  // A non-function is ignored rather than crashing the read.
  assert.equal(parseSecEdgarCandidateIndex(index, 10,
    { selects: "not a function" }).candidates.length, 2);
  assert.equal(parseSecEdgarCandidateIndex(index, 10,
    { selects: null }).candidates.length, 2);
});

test("AI99 b2b query: the predicate cannot add or alter a candidate", () => {
  const index = edgarIndexPayload();
  // A predicate that returns a truthy non-boolean must not select: only `true`
  // selects, so a sloppy predicate cannot widen a search.
  assert.equal(parseSecEdgarCandidateIndex(index, 10,
    { selects: () => "yes" }).candidates.length, 0);
  // A predicate that mutates the name it is handed changes nothing: it receives
  // an already-normalized string, and strings are values.
  const result = parseSecEdgarCandidateIndex(index, 10, {
    selects: name => { name.replace(/./g, "x"); return true; },
  });
  assert.equal(result.candidates[0].sourceName, "Fixture Holdings Incorporated");
});

test("AI99 b2b query: the browser's comparison fold agrees with the server's canonical",
  () => {
    // The workspace decides whether a pending idempotency key still belongs to
    // what is in the search box, and it must reach that decision the same way
    // the server reaches its query digest. Two folds that could disagree would
    // show up as `B2B_IDEMPOTENCY_CONFLICT` on a search the partner is entitled
    // to run, which is the defect this guards. So the agreement is asserted,
    // not asserted-in-a-comment: for every query the server ACCEPTS, the
    // comparison fold must equal the canonical the server derived.
    const accepted = [
      "Fixture Holdings",
      "  Fixture   Holdings  ",
      // The exact case an earlier version of the comparison got wrong. The
      // minimum length is a bound on the TEXT, and a canonical form can be
      // SHORTER than its text, so bounding the canonical refused queries the
      // server accepts -- and a retry of one minted a new idempotency key and
      // could open a duplicate campaign.
      "a-",
      "a.",
      "-a-",
      "x-",
      "ab",
      "3M.",
      "FIXTURE HOLDINGS",
      "Fixture, Holdings.",
      "ACME, Inc.",
      "acme inc",
      "AB-C",
      "ABC",
      "Ångström Systems",
      "Angstrom Systems",
      "Ｆｕｌｌｗｉｄｔｈ Ｃｏｒｐ",
      "Œuvre Group",
      "3M",
      "a1 b2 c3",
      "Säästöpankki Oyj",
      "Grüner Weg GmbH & Co. KG",
      "x".repeat(MAX_ORGANIZATION_QUERY_LENGTH),
      Array.from({ length: MAX_ORGANIZATION_QUERY_TOKENS }, (_, i) => "t" + i).join(" "),
    ];
    for (const value of accepted) {
      const normalized = normalizeOrganizationQuery(value);
      assert.equal(normalized.ok, true, value);
      assert.equal(organizationQueryComparison(value), normalized.query.canonical, value);
      // The property the run path depends on: re-normalizing the STORED TEXT
      // reproduces the same digest, so a campaign resumed later still describes
      // the query it was created with. Note the canonical form is deliberately
      // not re-normalized here — it is a comparison form, not a query, and
      // "a-" legitimately folds to "a", which is itself too short to be one.
      assert.equal(
        normalizeOrganizationQuery(normalized.query.text).query.queryDigest,
        normalized.query.queryDigest, value);
    }

    // Cosmetic differences the fold is meant to absorb really do collapse, so a
    // retyped name reuses its key instead of opening a second campaign.
    for (const [left, right] of [
      ["Fixture Holdings", "  fixture,  HOLDINGS "],
      ["ACME, Inc.", "acme inc"],
      ["Ångström Systems", "Angstrom Systems"],
    ]) {
      assert.equal(organizationQueryComparison(left), organizationQueryComparison(right),
        `${left} vs ${right}`);
    }

    // Genuinely different queries stay different, including the separator case
    // the fold is careful about: a non-alphanumeric run separates rather than
    // disappearing, so "AB-C" must never compare equal to "ABC".
    for (const [left, right] of [
      ["Fixture Holdings", "Other Industries"],
      ["AB-C", "ABC"],
      ["Fixture Holdings", "Fixture"],
      ["acme inc", "acme incorporated"],
    ]) {
      assert.notEqual(organizationQueryComparison(left), organizationQueryComparison(right),
        `${left} vs ${right}`);
    }

    // A letter with no Unicode compatibility decomposition has no ASCII fold,
    // so it becomes a separator like any other non-alphanumeric character
    // rather than being guessed at. "Œuvre" folds to "uvre", not "oeuvre":
    // the fold never invents a transliteration it cannot derive.
    assert.equal(organizationQueryComparison("Œuvre Group"), "uvre group");
    assert.notEqual(organizationQueryComparison("Œuvre Group"),
      organizationQueryComparison("OEuvre Group"));

    // A query the server refuses has no comparison identity at all, so it can
    // neither reuse a key nor have one bound to it.
    for (const refused of [
      "", "   ", "!!!", "...", "-", null, undefined, 42, {},
      "x".repeat(MAX_ORGANIZATION_QUERY_LENGTH + 1),
      "y".repeat(MAX_ORGANIZATION_QUERY_LENGTH * 4 + 1),
      Array.from({ length: MAX_ORGANIZATION_QUERY_TOKENS + 1 }, (_, i) => "t" + i).join(" "),
      "a",
    ]) {
      assert.equal(normalizeOrganizationQuery(refused).ok, false, String(refused));
      assert.equal(organizationQueryComparison(refused), null, String(refused));
    }
  });

test("AI99 b2b query: the fold has exactly one implementation", () => {
  // The crypto-free module is the single definition, and the query contract
  // re-exports it rather than keeping a copy. If someone adds a second fold,
  // this identity check is what notices.
  assert.equal(organizationQueryComparison, textModuleComparison);
  assert.equal(typeof organizationQueryTokens, "function");
  // The bounds come from the same place too, so the two sides cannot be
  // configured differently.
  assert.equal(MAX_ORGANIZATION_QUERY_LENGTH, textModuleMaxLength);
  assert.equal(MAX_ORGANIZATION_QUERY_TOKENS, textModuleMaxTokens);
});
