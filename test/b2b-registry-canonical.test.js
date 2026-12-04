// AI99 Phase 3a slice 2 — canonical serialization and fixed SHA-256 vectors.
//
// Phase 2R §16.2 corrections 2 and 5: a digest preimage must be self-delimiting,
// so no shift of a boundary between two parts can produce the same bytes. The
// vectors below are pinned so that a later change to the encoding cannot pass
// silently: it must bump CANONICAL_VERSION and restate the vectors.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  CANONICAL_VERSION,
  MAX_CANONICAL_PART_BYTES,
  MAX_CANONICAL_PARTS,
  canonicalBytes,
  canonicalDigest,
  comparableText,
  comparisonKey,
  isSha256Hex,
  isCanonicalInstant,
  isCanonicalDate,
} from "../server/b2b/registry-canonical.ts";

test("AI99 #3a slice2: the encoding version is pinned", () => {
  assert.equal(CANONICAL_VERSION, "b2b-canonical-v1");
  assert.equal(MAX_CANONICAL_PART_BYTES, 8192);
  assert.equal(MAX_CANONICAL_PARTS, 64);
});

test("AI99 #3a slice2: canonical bytes are length-prefixed and self-delimiting", () => {
  assert.equal(canonicalBytes("b2b.test", []), "16:b2b-canonical-v18:b2b.test");
  assert.equal(canonicalBytes("b2b.test", ["ab", "c"]), "16:b2b-canonical-v18:b2b.test2:ab1:c");
  assert.equal(canonicalBytes("b2b.test", ["a", "bc"]), "16:b2b-canonical-v18:b2b.test1:a2:bc");
  // Null and empty string are distinct encodings, so a missing value can never
  // canonicalize to a present empty one.
  assert.equal(canonicalBytes("b2b.test", [null]), "16:b2b-canonical-v18:b2b.test~");
  assert.equal(canonicalBytes("b2b.test", [""]), "16:b2b-canonical-v18:b2b.test0:");
  // The prefix counts UTF-8 bytes, not UTF-16 code units.
  assert.equal(canonicalBytes("b2b.test", ["OÜ"]), "16:b2b-canonical-v18:b2b.test3:OÜ");
  assert.equal(canonicalBytes("b2b.test", ["\u{1f600}"]), "16:b2b-canonical-v18:b2b.test4:\u{1f600}");
});

test("AI99 #3a slice2: fixed SHA-256 vectors", () => {
  const vectors = [
    [[], "a1d69aaf59b61793b872722c64d8b4cc105ebdf7684718f6b4aa8f460d2654f4"],
    [[null], "ad95210798072dcebce29fb5686ec78050f305ec4e1327a20853d9616cb436de"],
    [[""], "ef30f5553dfc9fff52c5731fff5f7c1a3eae1b3fda0ffeda13cd3369b6ec4c69"],
    [["ab", "c"], "56f8c005dbef22ed73b113e5647e3199be1ec5a3456977447781a8766820940f"],
    [["a", "bc"], "42e3f9d5de05d1405f3218a820e79837a92e04a61fc4f1167035fa35edb1afba"],
  ];
  for (const [parts, expected] of vectors) {
    assert.equal(canonicalDigest("b2b.test", parts), expected, `vector for ${JSON.stringify(parts)}`);
    // The digest is exactly SHA-256 over the canonical bytes, nothing else.
    assert.equal(
      createHash("sha256").update(canonicalBytes("b2b.test", parts), "utf8").digest("hex"),
      expected,
    );
  }
});

test("AI99 #3a slice2: a boundary shift between parts cannot collide", () => {
  assert.notEqual(canonicalDigest("b2b.test", ["ab", "c"]), canonicalDigest("b2b.test", ["a", "bc"]));
  assert.notEqual(canonicalDigest("b2b.test", ["a:b"]), canonicalDigest("b2b.test", ["a", "b"]));
  assert.notEqual(canonicalDigest("b2b.test", ["1:a"]), canonicalDigest("b2b.test", ["a"]));
  assert.notEqual(canonicalDigest("b2b.test", [null]), canonicalDigest("b2b.test", [""]));
  assert.notEqual(canonicalDigest("b2b.test", ["~"]), canonicalDigest("b2b.test", [null]));
  assert.notEqual(canonicalDigest("b2b.test", []), canonicalDigest("b2b.test", [null]));
});

test("AI99 #3a slice2: the domain separator is required and keeps preimage spaces apart", () => {
  assert.notEqual(canonicalDigest("b2b.one", ["x"]), canonicalDigest("b2b.two", ["x"]));
  // A domain cannot be shifted into a part either.
  assert.notEqual(canonicalDigest("b2b.a", ["b", "x"]), canonicalDigest("b2b.a.b", ["x"]));
  for (const domain of ["", "ab", "B2B.Test", "b2b test", "b2b.", ".b2b", "9b2b", null, 1, "a".repeat(121)]) {
    assert.throws(
      () => canonicalBytes(domain, []),
      /bounded lowercase canonical domain separator/,
      `domain ${String(domain)} must be rejected`,
    );
  }
});

test("AI99 #3a slice2: parts are bounded and typed", () => {
  assert.throws(() => canonicalBytes("b2b.test", [1]), /must be strings or null/);
  assert.throws(() => canonicalBytes("b2b.test", [undefined]), /must be strings or null/);
  assert.throws(() => canonicalBytes("b2b.test", [{}]), /must be strings or null/);
  assert.throws(() => canonicalBytes("b2b.test", "x"), /bounded part count/);
  assert.throws(
    () => canonicalBytes("b2b.test", new Array(MAX_CANONICAL_PARTS + 1).fill("x")),
    /bounded part count/,
  );
  assert.throws(
    () => canonicalBytes("b2b.test", ["x".repeat(MAX_CANONICAL_PART_BYTES + 1)]),
    /bounded byte length/,
  );
  // The bound is in bytes: a 4096-character two-byte string is still 8192 bytes.
  assert.ok(canonicalBytes("b2b.test", ["Ü".repeat(MAX_CANONICAL_PART_BYTES / 2)]).length > 0);
  assert.throws(
    () => canonicalBytes("b2b.test", ["Ü".repeat(MAX_CANONICAL_PART_BYTES / 2 + 1)]),
    /bounded byte length/,
  );
});

test("AI99 #3a slice2: comparableText normalizes without inventing a value", () => {
  assert.equal(comparableText("  Fixture   Organization\n"), "Fixture Organization");
  assert.equal(comparableText("Osau\u0308hing"), "Osau\u0308hing".normalize("NFKC"));
  // Nothing usable returns null, so a caller must decide explicitly.
  assert.equal(comparableText(""), null);
  assert.equal(comparableText("   "), null);
  assert.equal(comparableText(null), null);
  assert.equal(comparableText(42), null);
  assert.equal(comparableText("x".repeat(401)), null);
  assert.equal(comparableText("x".repeat(401), 500), "x".repeat(401));
  // Control characters and markup mean the value was never plain registry text.
  assert.equal(comparableText("Fixture\u0000Organization"), null);
  assert.equal(comparableText("<script>alert(1)</script>"), null);
  assert.equal(comparableText("Fixture <b>Organization</b>"), null);
});

test("AI99 #3a slice2: comparisonKey is a review signal, never an identity", () => {
  assert.equal(comparisonKey("Fixture Organization OÜ"), "fixture organization ou");
  assert.equal(comparisonKey("Fixture-Organization, Ltd."), "fixture-organization ltd");
  // Two different legal entities can share a comparison key. That is exactly why
  // it is not a merge key anywhere in the contracts.
  assert.equal(comparisonKey("Fixture Organization"), comparisonKey("FIXTURE  ORGANIZATION"));
});

test("AI99 #3a slice2: digest and timestamp validators are strict", () => {
  assert.ok(isSha256Hex("a".repeat(64)));
  assert.equal(isSha256Hex("A".repeat(64)), false);
  assert.equal(isSha256Hex("a".repeat(63)), false);
  assert.equal(isSha256Hex("a".repeat(65)), false);
  assert.equal(isSha256Hex(null), false);

  assert.ok(isCanonicalInstant("2026-01-02T03:04:05.678Z"));
  for (const bad of [
    "2026-01-02T03:04:05Z", "2026-01-02T03:04:05.678+00:00", "2026-01-02 03:04:05.678Z",
    "2026-02-30T00:00:00.000Z", "2026-13-01T00:00:00.000Z", "2026-01-02", "", null, 0,
  ]) {
    assert.equal(isCanonicalInstant(bad), false, `instant ${String(bad)} must be rejected`);
  }

  assert.ok(isCanonicalDate("2026-01-02"));
  assert.ok(isCanonicalDate("2024-02-29"));
  // An impossible month makes the Date invalid, which must return false rather
  // than throwing out of the validator.
  for (const bad of ["2026-02-30", "2026-13-01", "2026-00-10", "2026-1-2",
    "2026-01-02T00:00:00.000Z", "", null]) {
    assert.equal(isCanonicalDate(bad), false, `date ${String(bad)} must be rejected`);
  }
});
