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
  organizationQueryMatches,
  organizationQueryPredicate,
} from "../server/b2b/registry-organization-query.ts";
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
