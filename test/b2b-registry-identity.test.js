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
  IDENTITY_REGISTER_CODES,
  NATIONAL_REGISTER_CODES,
  NON_IDENTITY_REGISTER_CODES,
  SUPPLEMENTARY_REFERENCE_KINDS,
  isIdentityRegisterCode,
  jurisdictionOfRegisterCode,
  looksLikeEin,
  mayUseSupplementaryReferenceAsRegistryIdentifier,
  nonIdentityRegisterReason,
  organizationRegistryKey,
  normalizeRegistryIdentity,
  normalizeUsStateIdentity,
  parentHostCandidate,
  supplementaryOrganizationReference,
} from "../server/b2b/registry-identity.ts";
import {
  US_STATE_CODES,
  US_STATE_REGISTER_CODES,
  isSupportedJurisdictionCode,
  isUsStateJurisdictionCode,
  jurisdictionOwningRegisterCode,
  registerMatchesJurisdiction,
  usStateRegisterCode,
} from "../server/b2b/registry-jurisdiction.ts";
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
  // v2: the fifty state register slots are identity-bearing and SEC EDGAR is
  // not. The policy version is deliberately outside the key tuple, so the
  // Estonian and UK vectors below are byte-identical to the v1 ones.
  assert.equal(IDENTITY_NORMALIZATION_POLICY_VERSION, "b2b-registry-normalization-v2");
  assert.deepEqual([...NATIONAL_REGISTER_CODES], ["EE_ARIREGISTER", "UK_COMPANIES_HOUSE"]);
  assert.equal(IDENTITY_REGISTER_CODES.length, 52, "50 state registers plus 2 national ones");
  assert.deepEqual(
    [...IDENTITY_REGISTER_CODES],
    [...US_STATE_REGISTER_CODES, ...NATIONAL_REGISTER_CODES],
  );
  for (const code of IDENTITY_REGISTER_CODES) assert.ok(isIdentityRegisterCode(code));
  // BRIS has no machine interface; a CIK is a filer number, not a state entity
  // identifier; an EIN is federal. None of them can carry an identity, and each
  // refusal is recorded with its own reason rather than as "unknown code".
  assert.deepEqual(
    NON_IDENTITY_REGISTER_CODES.map(entry => entry.code),
    ["EU_BRIS", "US_SEC_EDGAR", "US_IRS_EIN"],
  );
  for (const entry of NON_IDENTITY_REGISTER_CODES) {
    assert.equal(isIdentityRegisterCode(entry.code), false);
    assert.ok(nonIdentityRegisterReason(entry.code).length > 20);
  }
  for (const code of ["ee_ariregister", "us_ca_state_register", "", null]) {
    assert.equal(isIdentityRegisterCode(code), false);
  }
});

test("AI99 #3a slice2: every state register slot maps to its own state jurisdiction", () => {
  assert.equal(US_STATE_CODES.length, 50);
  const jurisdictions = new Set();
  for (const state of US_STATE_CODES) {
    const registerCode = usStateRegisterCode(state);
    assert.equal(jurisdictionOfRegisterCode(registerCode), `US-${state}`);
    jurisdictions.add(jurisdictionOfRegisterCode(registerCode));
  }
  assert.equal(jurisdictions.size, 50, "fifty distinct state jurisdictions");
  // The District of Columbia and the territories are outside the fifty-state
  // scope and have no register slot here.
  for (const outside of ["DC", "PR", "VI", "GU", "AS", "MP"]) {
    assert.equal(jurisdictionOfRegisterCode(`US_${outside}_STATE_REGISTER`), null);
  }
  // A national register is not state-qualified.
  assert.equal(jurisdictionOfRegisterCode("EE_ARIREGISTER"), "EE");
  assert.equal(jurisdictionOfRegisterCode("UK_COMPANIES_HOUSE"), "GB");
  assert.equal(jurisdictionOfRegisterCode("US_SEC_EDGAR"), null);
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
      { registerCode: "US_CA_STATE_REGISTER", entityType: "LLC", sourceIdentifier: "202512345678" },
      "US-CA", "202512345678",
      "7bdd4a7bc67422b0da08200456e22a8b3f564dcb3a71cd10f8c1022c5067fc96",
    ],
    [
      { registerCode: "US_DE_STATE_REGISTER", entityType: "LLC", sourceIdentifier: "202512345678" },
      "US-DE", "202512345678",
      "dab1d27459dfcf73a54b3282cd5e257d9bf42539b532af8cb6f4707b77ff6fb2",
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

test("AI99 #3a slice2: all four identity parts participate in the key", () => {
  // jurisdiction, issuing register, entity type and state-issued identifier.
  const base = {
    registerCode: "US_CA_STATE_REGISTER", entityType: "LLC", sourceIdentifier: "202512345678",
  };
  const key = ok(base).registryKey;
  // 1. jurisdiction and 2. issuing register. They are a single axis now: a
  // register owns exactly one jurisdiction, so varying either varies both.
  assert.notEqual(
    ok({ ...base, registerCode: "US_NV_STATE_REGISTER" }).registryKey, key,
    "a different state is a different identity",
  );
  assert.notEqual(
    ok({ registerCode: "EE_ARIREGISTER", entityType: "LLC", sourceIdentifier: "11000001" })
      .registryKey,
    key,
    "a different register is a different identity",
  );
  // 3. entity type and 4. identifier.
  assert.notEqual(ok({ ...base, entityType: "CORP" }).registryKey, key);
  assert.notEqual(ok({ ...base, sourceIdentifier: "202512345679" }).registryKey, key);
});

test("AI99 #3a P1-03: a syntactically valid but inconsistent identity yields no key", () => {
  const california = {
    jurisdiction: "US-CA", registerCode: "US_CA_STATE_REGISTER",
    entityType: "LLC", normalizedIdentifier: "202512345678",
  };
  // The consistent identity is unchanged and still keys.
  assert.equal(
    organizationRegistryKey(california),
    ok({
      registerCode: "US_CA_STATE_REGISTER", entityType: "LLC", sourceIdentifier: "202512345678",
    }).registryKey,
  );

  // A jurisdiction the register does not issue for. Each of these previously
  // produced a stable, plausible key for an organization that cannot exist.
  for (const jurisdiction of ["US-NY", "US-DE", "US", "EE", "GB"]) {
    assert.throws(
      () => organizationRegistryKey({ ...california, jurisdiction }),
      /does not issue for|register that issues identities|complete normalized registry identity/,
      `${jurisdiction} must not key the California register`,
    );
  }
  // Specifically the California/New York pair named in the finding.
  assert.throws(
    () => organizationRegistryKey({ ...california, registerCode: "US_NY_STATE_REGISTER" }),
    /does not issue for/,
  );

  // A register that issues no identity at all, however well formed the rest is.
  for (const registerCode of [
    "US_SEC_EDGAR",       // a disclosure filer identifier, not a state identity
    "US_IRS_EIN",         // a federal tax identifier
    "EU_BRIS",            // a search layer over other registers
    "US_CA_SECOND_REGISTER", // a register slot nothing has established
    "US_DC_STATE_REGISTER",  // outside the fifty-state scope
    "US_ZZ_STATE_REGISTER",  // not a state at all
  ]) {
    assert.throws(
      () => organizationRegistryKey({ ...california, registerCode }),
      /register that issues identities/,
      `${registerCode} must not supply a registry key`,
    );
  }
  // A malformed subdivision is refused before ownership is even consulted.
  for (const jurisdiction of ["US-", "US-CALIF", "US-ZZ", "US-0", "EE-XX", "usca", "US_CA"]) {
    assert.throws(
      () => organizationRegistryKey({ ...california, jurisdiction }),
      /complete normalized registry identity|does not issue for/,
      `${jurisdiction} must not be a jurisdiction`,
    );
  }
  // And the separation the v2 policy records is intact: EDGAR stays a
  // supplementary reference with no path to a key.
  assert.equal(jurisdictionOfRegisterCode("US_SEC_EDGAR"), null);
  assert.equal(normalizeRegistryIdentity({
    registerCode: "US_SEC_EDGAR", entityType: "CORP", sourceIdentifier: "0000320193",
  }).reason, "REGISTER_NOT_IDENTITY_BEARING");
});

test("AI99 #3a P1-01: every one of the fifty states keys, and nothing else does", () => {
  const keys = new Set();
  for (const state of US_STATE_CODES) {
    const result = normalizeRegistryIdentity({
      registerCode: `US_${state}_STATE_REGISTER`,
      entityType: "LLC",
      sourceIdentifier: "202512345678",
    });
    assert.equal(result.ok, true, `${state} must normalize`);
    assert.equal(result.identity.jurisdiction, `US-${state}`);
    assert.equal(isSupportedJurisdictionCode(`US-${state}`), true, `US-${state} must be supported`);
    assert.equal(isUsStateJurisdictionCode(`US-${state}`), true);
    keys.add(result.registryKey);
  }
  // Fifty states, fifty distinct identities for one identifier string.
  assert.equal(keys.size, 50);
  // The three named vectors from the directive, spelled out.
  for (const state of ["CA", "DE", "NY"]) {
    assert.equal(isSupportedJurisdictionCode(`US-${state}`), true);
  }
  // Country-only codes are untouched, which is what keeps the EE/GB and the
  // EDGAR/BRIS capability rows byte-identical to the previous revision.
  for (const code of ["EE", "GB", "US", "EU"]) {
    assert.equal(isSupportedJurisdictionCode(code), true, `${code} must stay supported`);
    assert.equal(isUsStateJurisdictionCode(code), false);
  }
  // Unsupported subdivisions and malformed codes.
  for (const code of [
    "US-DC", "US-PR", "US-VI", "US-GU", "US-AS", "US-MP", // real, out of scope
    "US-ZZ", "US-XY", "US-CAL", "US-0", "US-1",           // not states
    "EE-XX", "GB-ENG", "EU-DE",                            // no subdivision set
    "US-", "-CA", "usca", "US_CA", "US-CA-X", "", "  ",    // malformed
  ]) {
    assert.equal(
      isSupportedJurisdictionCode(code), false, `${code} must not be a supported jurisdiction`,
    );
  }
  for (const value of [null, undefined, 42, {}, ["US-CA"]]) {
    assert.equal(isSupportedJurisdictionCode(value), false);
  }
  // Register ownership is a closed answer, not a guess.
  assert.equal(jurisdictionOwningRegisterCode("US_CA_STATE_REGISTER"), "US-CA");
  assert.equal(jurisdictionOwningRegisterCode("EE_ARIREGISTER"), "EE");
  assert.equal(jurisdictionOwningRegisterCode("UK_COMPANIES_HOUSE"), "GB");
  assert.equal(jurisdictionOwningRegisterCode("US_SEC_EDGAR"), null);
  assert.equal(jurisdictionOwningRegisterCode("US_DC_STATE_REGISTER"), null);
  // A register with no established owner constrains nothing; one with an owner
  // constrains exactly its own jurisdiction.
  assert.equal(registerMatchesJurisdiction("US_SEC_EDGAR", "US"), true);
  assert.equal(registerMatchesJurisdiction("US_CA_STATE_REGISTER", "US-CA"), true);
  assert.equal(registerMatchesJurisdiction("US_CA_STATE_REGISTER", "US-NY"), false);
  assert.equal(registerMatchesJurisdiction("US_CA_STATE_REGISTER", "US"), false);
  assert.equal(registerMatchesJurisdiction("EE_ARIREGISTER", "GB"), false);
  assert.equal(registerMatchesJurisdiction("US_CA_STATE_REGISTER", "US-ZZ"), false);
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
  for (const registerCode of ["DE_HANDELSREGISTER", "US_DC_STATE_REGISTER", "", null]) {
    assert.equal(
      failure({ registerCode, entityType: "GMBH", sourceIdentifier: "12345678" }),
      "REGISTER_NOT_SUPPORTED",
    );
  }
  // A known register that cannot carry an identity gets its own reason code.
  for (const registerCode of NON_IDENTITY_REGISTER_CODES.map(entry => entry.code)) {
    assert.equal(
      failure({ registerCode, entityType: "CORP", sourceIdentifier: "320193" }),
      "REGISTER_NOT_IDENTITY_BEARING",
      `${registerCode} must not be accepted as an identity register`,
    );
  }
});

test("AI99 #3a slice2: the same state identifier in two states is two identities", () => {
  // Formation numbers are unique only within the issuing state's register.
  const ca = ok({
    registerCode: "US_CA_STATE_REGISTER", entityType: "LLC", sourceIdentifier: "202512345678",
  });
  const de = ok({
    registerCode: "US_DE_STATE_REGISTER", entityType: "LLC", sourceIdentifier: "202512345678",
  });
  assert.equal(ca.identity.normalizedIdentifier, de.identity.normalizedIdentifier);
  assert.equal(ca.identity.jurisdiction, "US-CA");
  assert.equal(de.identity.jurisdiction, "US-DE");
  assert.notEqual(ca.registryKey, de.registryKey);
  // The state convenience entry point agrees with the explicit register code.
  assert.equal(
    normalizeUsStateIdentity({ state: "CA", entityType: "LLC", sourceIdentifier: "202512345678" })
      .registryKey,
    ca.registryKey,
  );
  assert.equal(
    normalizeUsStateIdentity({ state: "DC", entityType: "LLC", sourceIdentifier: "1" }).reason,
    "REGISTER_NOT_SUPPORTED",
  );
});

test("AI99 #3a slice2: a state identifier is case-folded and nothing more", () => {
  const base = { registerCode: "US_WY_STATE_REGISTER", entityType: "LLC" };
  // No state's official format has been verified, so no leading zero is
  // stripped and no separator is removed: two forms stay two identities.
  assert.equal(ok({ ...base, sourceIdentifier: "2024-001234" }).identity.normalizedIdentifier, "2024-001234");
  assert.equal(ok({ ...base, sourceIdentifier: "abc 123" }).identity.normalizedIdentifier, "ABC 123");
  assert.notEqual(
    ok({ ...base, sourceIdentifier: "0001234" }).registryKey,
    ok({ ...base, sourceIdentifier: "1234" }).registryKey,
  );
  assert.notEqual(
    ok({ ...base, sourceIdentifier: "2024-001234" }).registryKey,
    ok({ ...base, sourceIdentifier: "2024001234" }).registryKey,
  );
  // An EIN-shaped string is refused whichever field it arrives in.
  assert.ok(looksLikeEin("12-3456789"));
  assert.equal(looksLikeEin("123456789"), false);
  assert.equal(failure({ ...base, sourceIdentifier: "12-3456789" }), "IDENTIFIER_UNUSABLE");
});

test("AI99 #3a slice2: a CIK or EIN is a supplementary reference, never an identity", () => {
  assert.deepEqual([...SUPPLEMENTARY_REFERENCE_KINDS], ["SEC_CIK", "FEDERAL_EIN"]);
  assert.equal(mayUseSupplementaryReferenceAsRegistryIdentifier(), false);
  // A CIK keeps its documented ten-digit zero-padded form, and an EIN its
  // two-dash-seven shape. Neither carries a registry key, and neither type
  // has a member that could produce one.
  const cik = supplementaryOrganizationReference({ kind: "SEC_CIK", value: "320193" });
  assert.equal(cik.normalizedValue, "0000320193");
  assert.equal(cik.mayEstablishRegistryIdentity, false);
  assert.equal("registryKey" in cik, false);
  assert.ok(isSha256Hex(cik.referenceDigest));
  assert.equal(
    supplementaryOrganizationReference({ kind: "SEC_CIK", value: "0000320193" }).referenceDigest,
    cik.referenceDigest,
  );
  const ein = supplementaryOrganizationReference({ kind: "FEDERAL_EIN", value: "12-3456789" });
  assert.equal(ein.normalizedValue, "12-3456789");
  assert.equal(ein.mayEstablishRegistryIdentity, false);
  for (const bad of [
    { kind: "STATE_FILING", value: "1" }, { kind: "SEC_CIK", value: "00000000000" },
    { kind: "SEC_CIK", value: "0" }, { kind: "FEDERAL_EIN", value: "1234567" }, null,
  ]) {
    assert.equal(supplementaryOrganizationReference(bad), null);
  }
  // Neither kind is a register code, so neither can be passed as one.
  for (const code of ["SEC_CIK", "FEDERAL_EIN", "US_IRS_EIN"]) {
    assert.equal(isIdentityRegisterCode(code), false);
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
