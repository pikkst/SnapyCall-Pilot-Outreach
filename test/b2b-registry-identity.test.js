// AI99 Phase 3a slice 2 — canonical registry identity normalization.
//
// The accepted architecture's identity tuple is
// jurisdiction + registerCode + entityType + normalizedRegistryIdentifier.
// Nothing else may become an identity, and in particular never a website host,
// a name similarity, an address or a model's confidence. All identifiers below
// are synthetic: no real registry record or personal data appears in them.
import test from "node:test";
import assert from "node:assert/strict";

import {
  REGISTRY_IDENTITY_DOMAIN,
  IDENTITY_NORMALIZATION_POLICY_VERSION,
  SUPPORTED_REGISTER_CODES,
  UNSUPPORTED_IDENTITY_REGISTER_CODES,
  isSupportedRegisterCode,
  organizationRegistryKey,
  normalizeRegistryIdentity,
  parentHostCandidate,
} from "../server/b2b/registry-identity.ts";
import { canonicalDigest, isSha256Hex } from "../server/b2b/registry-canonical.ts";

function ok(input) {
  const result = normalizeRegistryIdentity(input);
  assert.equal(result.ok, true, `expected normalization to succeed: ${JSON.stringify(input)}`);
  return result;
}

function failure(input) {
  const result = normalizeRegistryIdentity(input);
  assert.equal(result.ok, false, `expected normalization to fail: ${JSON.stringify(input)}`);
  return result.reason;
}

test("AI99 #3a slice2: the identity policy and register set are pinned", () => {
  assert.equal(REGISTRY_IDENTITY_DOMAIN, "b2b-registry-identity-v1");
  assert.equal(IDENTITY_NORMALIZATION_POLICY_VERSION, "b2b-registry-normalization-v1");
  assert.deepEqual([...SUPPORTED_REGISTER_CODES], [
    "EE_ARIREGISTER", "UK_COMPANIES_HOUSE", "US_SEC_EDGAR",
  ]);
  // Phase 2R: BRIS has no documented machine interface, so no identifier can be
  // retrieved from it. It stays explicitly unsupported rather than guessed at.
  assert.deepEqual([...UNSUPPORTED_IDENTITY_REGISTER_CODES], ["EU_BRIS"]);
  for (const code of SUPPORTED_REGISTER_CODES) assert.ok(isSupportedRegisterCode(code));
  for (const code of ["EU_BRIS", "ee_ariregister", "", null]) {
    assert.equal(isSupportedRegisterCode(code), false);
  }
});

test("AI99 #3a slice2: fixed identity key vectors", () => {
  const vectors = [
    [
      { registerCode: "EE_ARIREGISTER", entityType: "OÜ", sourceIdentifier: "12345678" },
      "EE", "12345678",
      "695d268e12771b643aaa97055653c19f53d9a33dc727f35e0f618921593b836d",
    ],
    [
      { registerCode: "UK_COMPANIES_HOUSE", entityType: "LTD", sourceIdentifier: "SC123456" },
      "GB", "SC123456",
      "5eb73b257f3446a458e598c9074639167e7d33c02503dfd69c712ebb91746a03",
    ],
    [
      { registerCode: "US_SEC_EDGAR", entityType: "CORP", sourceIdentifier: "320193" },
      "US", "0000320193",
      "7c5524446d0880ea4ffc5ca6818e78f9a82f96ca4d65e2a22ef393bd70316ec0",
    ],
  ];
  for (const [input, jurisdiction, normalized, expectedKey] of vectors) {
    const result = ok(input);
    assert.equal(result.identity.jurisdiction, jurisdiction);
    assert.equal(result.identity.normalizedIdentifier, normalized);
    assert.equal(result.identity.sourceIdentifier, input.sourceIdentifier);
    assert.equal(result.identity.normalizationPolicyVersion, IDENTITY_NORMALIZATION_POLICY_VERSION);
    assert.equal(result.registryKey, expectedKey, `key vector for ${input.registerCode}`);
    assert.ok(isSha256Hex(result.registryKey));
    assert.ok(Object.isFrozen(result.identity));
    // The key is exactly the documented tuple under the identity domain.
    assert.equal(
      canonicalDigest(REGISTRY_IDENTITY_DOMAIN, [
        jurisdiction, input.registerCode, result.identity.entityType, normalized,
      ]),
      expectedKey,
    );
  }
});

test("AI99 #3a slice2: the key is derived only from the four identity parts", () => {
  const base = { registerCode: "EE_ARIREGISTER", entityType: "OÜ", sourceIdentifier: "12345678" };
  const key = ok(base).registryKey;
  // The unnormalized source form is recorded but is not part of the identity.
  assert.equal(ok({ ...base, sourceIdentifier: " 0001234-5678 " }).registryKey, key);
  assert.equal(ok({ ...base, sourceIdentifier: "0001234.5678" }).identity.sourceIdentifier, "0001234.5678");
  // Every identity part does change the key.
  assert.notEqual(ok({ ...base, entityType: "MTÜ" }).registryKey, key);
  assert.notEqual(ok({ ...base, sourceIdentifier: "12345679" }).registryKey, key);
  assert.notEqual(
    ok({ registerCode: "UK_COMPANIES_HOUSE", entityType: "OÜ", sourceIdentifier: "12345678" }).registryKey,
    key,
  );
});

test("AI99 #3a slice2: the same number in two registers is two identities", () => {
  // A registry identifier is unique only within its issuing register.
  const ee = ok({ registerCode: "EE_ARIREGISTER", entityType: "OÜ", sourceIdentifier: "12345678" });
  const uk = ok({ registerCode: "UK_COMPANIES_HOUSE", entityType: "OÜ", sourceIdentifier: "12345678" });
  assert.equal(ee.identity.normalizedIdentifier, uk.identity.normalizedIdentifier);
  assert.notEqual(ee.registryKey, uk.registryKey);
});

test("AI99 #3a slice2: an unsupported register never yields an identity", () => {
  for (const registerCode of [...UNSUPPORTED_IDENTITY_REGISTER_CODES, "DE_HANDELSREGISTER", "", null]) {
    assert.equal(
      failure({ registerCode, entityType: "GMBH", sourceIdentifier: "12345678" }),
      "REGISTER_NOT_SUPPORTED",
    );
  }
});

test("AI99 #3a slice2: a jurisdiction asserted against a known register is a failure, not a correction", () => {
  assert.equal(
    failure({
      registerCode: "EE_ARIREGISTER", jurisdiction: "FI",
      entityType: "OÜ", sourceIdentifier: "12345678",
    }),
    "JURISDICTION_MISMATCH",
  );
  // The matching assertion is accepted and the register still decides.
  assert.equal(
    ok({
      registerCode: "UK_COMPANIES_HOUSE", jurisdiction: "GB",
      entityType: "LTD", sourceIdentifier: "SC123456",
    }).identity.jurisdiction,
    "GB",
  );
  // GB, not UK: the register code's own prefix is not a jurisdiction code.
  assert.equal(
    failure({
      registerCode: "UK_COMPANIES_HOUSE", jurisdiction: "UK",
      entityType: "LTD", sourceIdentifier: "SC123456",
    }),
    "JURISDICTION_MISMATCH",
  );
});

test("AI99 #3a slice2: Estonian identifiers drop insignificant leading zeros only", () => {
  const base = { registerCode: "EE_ARIREGISTER", entityType: "OÜ" };
  // The official REST path parameter is integer-typed, so leading zeros carry
  // no meaning and both forms denote one entity.
  for (const sourceIdentifier of ["12345678", "0012345678", "12 345 678", "12345-678", "12.345.678"]) {
    assert.equal(ok({ ...base, sourceIdentifier }).identity.normalizedIdentifier, "12345678");
  }
  assert.equal(ok({ ...base, sourceIdentifier: "1234" }).identity.normalizedIdentifier, "1234");
  for (const sourceIdentifier of ["0", "000", "123", "0000123", "", "   ", "EE12345678", "12345678A", "1234567890123"]) {
    assert.equal(
      failure({ ...base, sourceIdentifier }),
      "IDENTIFIER_UNUSABLE",
      `EE identifier ${JSON.stringify(sourceIdentifier)} must be rejected`,
    );
  }
});

test("AI99 #3a slice2: a UK company number is accepted only in the form the register returns", () => {
  const base = { registerCode: "UK_COMPANIES_HOUSE", entityType: "LTD" };
  assert.equal(ok({ ...base, sourceIdentifier: "sc123456" }).identity.normalizedIdentifier, "SC123456");
  assert.equal(ok({ ...base, sourceIdentifier: "SC 123 456" }).identity.normalizedIdentifier, "SC123456");
  assert.equal(ok({ ...base, sourceIdentifier: "01234567" }).identity.normalizedIdentifier, "01234567");
  // A short input is rejected rather than zero-padded: no padding rule is
  // documented, and inventing one could map two inputs onto one identity.
  for (const sourceIdentifier of ["1234567", "123456789", "ABCDEFGH", "SC12345!", ""]) {
    assert.equal(
      failure({ ...base, sourceIdentifier }),
      "IDENTIFIER_UNUSABLE",
      `UK identifier ${JSON.stringify(sourceIdentifier)} must be rejected`,
    );
  }
  // Leading zeros are significant here, so these are two distinct identities.
  assert.notEqual(
    ok({ ...base, sourceIdentifier: "01234567" }).registryKey,
    ok({ ...base, sourceIdentifier: "12345670" }).registryKey,
  );
});

test("AI99 #3a slice2: a CIK is zero-padded to the documented ten digits", () => {
  const base = { registerCode: "US_SEC_EDGAR", entityType: "CORP" };
  for (const sourceIdentifier of ["320193", "0000320193", "320-193", "320 193"]) {
    assert.equal(ok({ ...base, sourceIdentifier }).identity.normalizedIdentifier, "0000320193");
  }
  assert.equal(ok({ ...base, sourceIdentifier: "1" }).identity.normalizedIdentifier, "0000000001");
  for (const sourceIdentifier of ["0", "00000000000", "CIK0000320193", "", "32019X"]) {
    assert.equal(
      failure({ ...base, sourceIdentifier }),
      "IDENTIFIER_UNUSABLE",
      `CIK ${JSON.stringify(sourceIdentifier)} must be rejected`,
    );
  }
});

test("AI99 #3a slice2: an entity type is normalized but non-ASCII legal forms survive", () => {
  const base = { registerCode: "EE_ARIREGISTER", sourceIdentifier: "12345678" };
  assert.equal(ok({ ...base, entityType: "oü" }).identity.entityType, "OÜ");
  assert.equal(ok({ ...base, entityType: " mtü " }).identity.entityType, "MTÜ");
  assert.equal(ok({ ...base, entityType: "sihtasutus" }).identity.entityType, "SIHTASUTUS");
  assert.equal(ok({ ...base, entityType: "public limited" }).identity.entityType, "PUBLIC_LIMITED");
  // A real Nordic legal form, kept intact rather than stripped to "AS".
  assert.equal(ok({ ...base, entityType: "a/s" }).identity.entityType, "A/S");
  assert.notEqual(
    ok({ ...base, entityType: "A/S" }).registryKey,
    ok({ ...base, entityType: "AS" }).registryKey,
  );
  for (const entityType of ["", "   ", "<b>OÜ</b>", "OÜ".repeat(20), null, 42]) {
    assert.equal(
      failure({ ...base, entityType }),
      "ENTITY_TYPE_UNUSABLE",
      `entity type ${JSON.stringify(entityType)} must be rejected`,
    );
  }
});

test("AI99 #3a slice2: organizationRegistryKey refuses an incomplete identity", () => {
  const complete = {
    jurisdiction: "EE", registerCode: "EE_ARIREGISTER",
    entityType: "OÜ", normalizedIdentifier: "12345678",
  };
  assert.ok(isSha256Hex(organizationRegistryKey(complete)));
  for (const override of [
    { jurisdiction: "ee" }, { jurisdiction: "EST" }, { jurisdiction: "" },
    { registerCode: "ee" }, { registerCode: "" },
    { entityType: "" }, { entityType: "X".repeat(33) }, { entityType: null },
    { normalizedIdentifier: "" }, { normalizedIdentifier: "x".repeat(65) }, { normalizedIdentifier: null },
  ]) {
    assert.throws(
      () => organizationRegistryKey({ ...complete, ...override }),
      /complete normalized registry identity is required/,
      `override ${JSON.stringify(override)} must be rejected`,
    );
  }
});

test("AI99 #3a slice2: a host is a review signal and never an identity", () => {
  // parentHostCandidate is deterministic but deliberately not public-suffix
  // accurate, and it is never used as a merge key anywhere in the contracts.
  assert.equal(parentHostCandidate("www.example.invalid"), "example.invalid");
  assert.equal(parentHostCandidate("Careers.Example.Invalid"), "example.invalid");
  assert.equal(parentHostCandidate("example.co.uk"), "co.uk");
  assert.equal(parentHostCandidate("example"), null);
  assert.equal(parentHostCandidate("example.123"), null);
  assert.equal(parentHostCandidate("exa_mple.invalid"), null);
  assert.equal(parentHostCandidate("-example.invalid"), null);
  assert.equal(parentHostCandidate("https://example.invalid"), null);
  assert.equal(parentHostCandidate("x".repeat(254)), null);
  assert.equal(parentHostCandidate(null), null);

  // Two different legal entities sharing one host stay two identities. A shared
  // website is not evidence that two registry records are the same organization.
  const first = ok({ registerCode: "EE_ARIREGISTER", entityType: "OÜ", sourceIdentifier: "12345678" });
  const second = ok({ registerCode: "EE_ARIREGISTER", entityType: "MTÜ", sourceIdentifier: "87654321" });
  assert.notEqual(first.registryKey, second.registryKey);
  assert.equal(
    parentHostCandidate("www.example.invalid"),
    parentHostCandidate("shop.example.invalid"),
    "the host signal is identical, which is exactly why it cannot merge them",
  );
  // Nothing in the identity derives from the host at all.
  for (const result of [first, second]) {
    assert.deepEqual(Object.keys(result.identity).sort(), [
      "entityType", "jurisdiction", "normalizationPolicyVersion",
      "normalizedIdentifier", "registerCode", "sourceIdentifier",
    ]);
  }
});

test("AI99 #3a slice2: a non-object input fails closed", () => {
  for (const input of [null, undefined, "EE_ARIREGISTER", 42, {}]) {
    const result = normalizeRegistryIdentity(input);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "REGISTER_NOT_SUPPORTED");
  }
});
