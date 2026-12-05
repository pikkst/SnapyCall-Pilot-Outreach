# AI99 Phase 2R — Global Official Registry Feasibility and Adapter Architecture

**Status:** read-only findings and design proposal. Awaiting CTO review. **No runtime code, schema
change, migration, live registry request, account, contract or API key exists as a result of this
phase.**
**Repository baseline:** `79de8dccca0f9dfee6882a802df78bbcb608becd`
**Architecture HEAD this builds on:** `ed36d202b7f540caff1e6572e1c73316e334b21d`
(§12 CTO amendment, registry-first, accepted 2026-12-04)
**Related:** [architecture proposal](AI99_B2B_ORGANIZATION_ARCHITECTURE_PROPOSAL.md),
[audit record](AI99_B2B_ARCHITECTURE_DECISION_RECORD.md)
**Research date:** 2026-12-04. Every official page cited below was read on that date.

## 0. Method and evidence classes

Four labels are used throughout, and no claim appears without one:

- **CODE-CONFIRMED FACT** — read in this repository at the stated file and line.
- **OFFICIAL SOURCE FACT** — read on the register operator's own documentation page, with the URL
  given. Short direct quotes are marked with quotation marks.
- **INFERENCE** — a conclusion drawn from the above, not stated by either.
- **UNKNOWN** — not established. Never silently converted into a negative.

**What was done:** read-only inspection of this repository; reading of official operator
documentation pages; offline design.

**What was deliberately not done,** per the Phase 2R restrictions: no live registry API request, no
portal query, no company record retrieved, no bulk file downloaded, no account registration, no
contract acceptance, no API key creation, no paid request, no scraping, no runtime or schema change.
One consequence is recorded honestly: the Estonian REST OpenAPI document at
`https://ar-rest.rik.ee/openapi.json` and the Companies House Swagger document were **not**
retrieved, because both are served by the API hosts themselves. Field lists below therefore come
from the operators' human-readable documentation pages, which is a weaker source than the machine
specification for exact nullability and types. Everything marked UNKNOWN for that reason is flagged.

---

## 1. Deliverable 1 — Estonia registry feasibility report

Operator: Registrite ja Infosüsteemide Keskus (RIK), Centre of Registers and Information Systems.

### 1.1 Access channels — there are three, and they differ fundamentally

| Channel | Contract | Auth | Cost | OFFICIAL SOURCE |
| --- | --- | --- | --- | --- |
| **Open data bulk files** (JSON, XML, CSV, Parquet) | none | none | free, licence acceptance required | [downloading-open-data](https://avaandmed.ariregister.rik.ee/en/downloading-open-data) |
| **XML/SOAP services** (X-Road / `ariregxmlv6.rik.ee`) | **required** | e-Business Register username + password | **free** when the contract covers only e-Business Register API services | [introduction-api-services](https://avaandmed.ariregister.rik.ee/en/open-data-api/introduction-api-services) |
| **REST API** (`ar-rest.rik.ee`) | **required** | API key → bearer token via `GET /keyLogin/` | not stated | [api-key-authentication](https://avaandmed.ariregister.rik.ee/en/business-registry-rest-api/api-key-authentication) |

OFFICIAL SOURCE FACT: "In order to use open data API or XML services, it is necessary to sign an
agreement with the Registers and Information Systems Center", with the Autocomplete service and the
e-invoice-recipient query excepted; and "When concluding the contract only for the use of the
e-Business Register API services, the use of the services is free of charge." Contract applications
"are reviewed within five working days"
([introduction-api-services](https://avaandmed.ariregister.rik.ee/en/open-data-api/introduction-api-services)).

OFFICIAL SOURCE FACT: the REST API key is not self-service — "After signing the agreement, the
contractual client creates an API key under their user account"
([api-key-authentication](https://avaandmed.ariregister.rik.ee/en/business-registry-rest-api/api-key-authentication)).

### 1.2 The decisive legal finding — automated access is contract-gated, not open

OFFICIAL SOURCE FACT — [RIK terms of use for the open service](https://www.rik.ee/en/asutusest/kasutustingimused),
clause 2.3: "Use of the Service is prohibited by automated scripts, programs or tools." Four
exceptions are listed: services under a contract for the use of the XML Services; the web
autocomplete URL; "to open data"; and "written reproducible authorisation from the Administrator".
Clause 2.2 states that any processing of the data, including downloading, counts as use of the
Service. Clause 4.3: "The extraction or reutilisation of the whole or a substantial part of the
database is permitted only under conditions agreed with the Administrator. This paragraph does not
apply to the use of a set of open data."

OFFICIAL SOURCE FACT — [General Conditions for the Use of Inquiry Systems](https://abiinfo.rik.ee/en/general-conditions-use-inquiry-systems-centre-registers-and-information-systems),
version dated 01.08.2025, stated valid from 10 July 2026, clause 6.6: "The Client is not permitted
to use programs in query systems that are not intended for general-purpose Internet browsing or
whose operation is not directly controlled by a person", naming "scripts, robots and automated tools"
and excepting "those websites for which an agreement has been concluded to use XML services".
Clause 10.3: RIK may claim "a contractual penalty in the amount of up to 10,000 (ten thousand)
euros for each violation." Clause 7.2.1 allows access restriction for a 6.6 breach; clause 8.3
allows cancellation without notice.

**INFERENCE, and the single most important conclusion of this phase:** there are exactly two lawful
automated paths into the Estonian register — the open-data bulk files, and a signed RIK agreement
covering the XML (or REST) services. Any third approach, including reading the public portal with
our existing HTTPS page reader, is prohibited by clause 2.3 and carries a stated contractual penalty
exposure of up to €10,000 per violation. Phase 3b must not treat "the portal is publicly visible"
as access. This is exactly the directive's warning that public portal visibility is not unrestricted
automated access, and the operator says so in its own terms.

### 1.3 Usage limits

OFFICIAL SOURCE FACT ([introduction-api-services](https://avaandmed.ariregister.rik.ee/en/open-data-api/introduction-api-services)):
"Maximum number of query answers per contract partner: 50 000 pcs/day"; "Maximum number of
simultaneous queries per contract partner: 1 query"; "An additional IP-based limit of 20 requests
per minute applies when downloading documents"; "If the volumes are exceeded, the contractual
partner's rights to make inquiries are restricted." Larger daily volumes require advance written
justification to RIK, which decides.

**INFERENCE:** a concurrency limit of exactly one query per contract partner means the registry
adapter must be strictly serialized per contract, not merely rate-limited. That is an architectural
constraint, not a tuning parameter.

### 1.4 Pricing

OFFICIAL SOURCE FACT: the [price list](https://ariregister.rik.ee/eng/pricelist) states no per-query,
per-month or subscription price for API or XML services. The only figure on it is "Public file
documents of NGOs - 2€". Prices are "prescribed with Regulation No. 2 of the Minister of Justice
from 04.01.2023". General Conditions clause 5.1: "The Client has the right to use the services of
the e-business register free of charge, except for the query of documents in the public file of a
non-profit association."

**INFERENCE:** Estonian Business Register queries are free of monetary charge under contract; the
only chargeable item encountered is NGO public-file documents. UNKNOWN: whether any volume tier
above 50 000 answers/day carries a fee.

### 1.5 Fields actually retrievable programmatically

OFFICIAL SOURCE FACT. Organization-level, from
[detailed company data query](https://avaandmed.ariregister.rik.ee/en/open-data-api/detailed-company-data-query)
(`arireg.detailandmed_v2`, SOAP) and
[company general data](https://avaandmed.ariregister.rik.ee/en/business-registry-rest-api/company-general-data)
(REST `GET /company/{registryCode}/generalData`):

| Concept | SOAP field | REST field |
| --- | --- | --- |
| Registry code | `ariregistri_kood` | `registryCode` |
| Internal entity id | `ettevotja_id` | `companyId` |
| Name | `nimi` | `legalEntityName`, `legalEntityNames` |
| VAT number | `kmkr_number` | `vatID` |
| Status | `staatus` | `status` |
| Legal form / subtype | `oiguslik_vorm`, `oigusliku_vormi_alaliik` | `legalForm`, `legalFormSubtypes` |
| Addresses | `aadressid`, `juhatuse_asukoha_aadressid`, `kontaktisiku_aadressid` | `addresses`, `boardLocationAddresses`, `contactPersonAddresses` |
| Capital | `kapitalid` | `capitals` |
| Contact channels | `sidevahendid` with `liik` ∈ FAX / TEL / EMAIL | `commMeans` with EMAIL / TEL / WWW |
| Activity classification | `teatatud_tegevusalad` (`emtak_kood`, `nace_kood`, `on_pohitegevusala`) | `reportedActivities` (`emtakCode`, `naceCode`) |
| First entry date | `esmaregistreerimise_kpv` | `firstEntryTime` |

Representatives, from the SOAP detailed query and REST
[company related persons](https://avaandmed.ariregister.rik.ee/en/business-registry-rest-api/company-related-persons)
(`GET /company/{registryCode}/relatedPersons`) and
[representation rights](https://avaandmed.ariregister.rik.ee/en/business-registry-rest-api/representation-rights)
(`GET /person/representationRights`):

| Concept | SOAP | REST |
| --- | --- | --- |
| Persons on registry card | `isikuandmed.kaardile_kantud_isikud` | `relatedPersons.personsOnCard` (required) |
| Role code / text | `isiku_roll` (e.g. `ASES`) | `person.role` (e.g. `JUHL`, `OSAN`, `N`), `person.roleAsText` |
| Person type | `isiku_tyyp` | `person.type`, `personType` (`J` / `P`) |
| Name | `nimi_arinimi`, `eesnimi` | `person.firstName`, `person.surnameLegalEntityName` |
| Identity code | `isikukood_registrikood` | `person.identityCode`, `person.foreignCode` + country |
| Birthday | — | `person.birthday` |
| Connection dates | `algus_kpv`, `lopp_kpv` | `person.startDate`, `person.endDate`, record `expirationDate` |
| Representation rights, normal rule | `esindusoiguse_normaalregulatsioonid` | `representationRightNormalRulings[].content` (free text) |
| Representation rights, special conditions | `esindusoiguse_eritingimused` | `representationRightSpecialConditions` (free text) |
| Sole vs joint representation | UNKNOWN from the page | `person.exclusiveRightOfRepresentation` (boolean), `representationRightGroups` |
| Non-card persons | `kaardivalised_isikud` | `nonCardRelatedPersons` |
| Shareholders | `osapandid_tingimuslikud_voorandamised`, shareholder blocks | `shareholders`, `sharePercentage`, `shareSize` |

**Estonia is the strongest source found for representation rights**, and the only one of the four
that exposes them in a partly structured form: a role code, a boolean sole-representation flag and
joint-representation groups, with free text for the normal rule and special conditions.

### 1.6 Email fields in Estonia — the one source that has a person-level email field

OFFICIAL SOURCE FACT: `commMeans` / `sidevahendid` carries an `EMAIL` channel at **company** level.
OFFICIAL SOURCE FACT: the REST related-persons schema carries an `email` field ("E-mail address")
on `personsOnCard`, `nonCardRelatedPerson` and `buildingAssociationParticipant` entries.
UNKNOWN: whether that person-level `email` is the person's own mailbox or a company contact address
repeated onto the person record — the documentation page does not say, and we did not call the
endpoint to find out.
OFFICIAL SOURCE FACT: `GET /person/representationRights` carries no email field.
OFFICIAL SOURCE FACT: no email or phone field appears in any of the eight open-data bulk datasets'
field lists; "Contacts" is listed in the General data set without detail.

**INFERENCE:** this is the only register of the four where a registry-sourced *person-attributed*
email could exist. It must not be promoted to a decision-maker email by its presence alone — its
semantics are UNKNOWN, and under §3.3 of the architecture proposal a named-person email needs
explicit association evidence. Resolving the semantics requires either a documentation answer from
RIK or a single authorized live call under a signed agreement. Until then the field is modelled as
`WITHHELD`-equivalent: present but not interpretable.

### 1.7 Open data: coverage, freshness, personal data, licence

OFFICIAL SOURCE FACT ([downloading-open-data](https://avaandmed.ariregister.rik.ee/en/downloading-open-data)):
eight Business Register datasets; files contain "only public data of legal entities currently in the
register, with statuses entered in the register, in liquidation or in bankruptcy"; the eight sets are
"updated once a day" and annual-report sets "initially updated once a month"; "Attention! From
November 1, 2024, open data files do not contain personal identification number information."
Licence is linked as [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode), and
"Downloading open data requires acceptance of the license terms." Open-data datasets include a
"Persons on registry card" set with role, person name, entry and end date, and "Specifications in
the right of representation as text".

OFFICIAL SOURCE FACT ([terms of service](https://avaandmed.ariregister.rik.ee/en/terms-service)):
reuse for commercial or non-commercial purposes is possible, but "disclosing the data does not mean
that anything can be done with the data", and GDPR "must be taken into account"; for personal data
outside open data, individuals may object and request deletion where there is no Article 6 basis.

**INFERENCE:** the open-data route gives lawful, automation-permitted, zero-cost access to
organization identity *and* registry-card representatives with their roles, dates and
representation-rights text — without any contract. It is daily-batch rather than real-time, lacks
personal identification codes since 1 Nov 2024, and does not contain email. For a registry-first
B2B engine this is a better starting point than the API: it carries the fields that matter for
LEGAL_REPRESENTATIVE evidence, under an explicit licence, with no automation prohibition and no
penalty exposure.

### 1.8 Beneficial ownership

OFFICIAL SOURCE FACT: a beneficial-owners open dataset and a `Query of Beneficial owners data` XML
service are documented. General Conditions clause 8.1.1 limits TEKSA beneficial-owner data access
"for up to 3 (three) years". UNKNOWN: a third-party aggregator claims beneficial-owner data ceased
to be published as open data from 10 July 2026; this was **not** confirmed on any RIK page.
**Out of scope** by directive §6 — not to be collected in this phase, and no adapter capability is
proposed for it.

### 1.9 Estonia feasibility verdict

**Feasible, with a clear sequencing constraint.** Open data first (no contract, automation
permitted, CC BY 4.0, daily, carries representatives and representation-rights text). XML/REST
services second, and only after a signed RIK agreement, because clause 2.3 and clause 6.6 prohibit
automated access without one. Portal reading is not an option at all.

---

## 2. Deliverable 2 — Global registry capability matrix

OFFICIAL SOURCE FACT in every cell unless marked otherwise. "Representatives" means persons with
registered standing in the organization; "reps' rights" means documented representation authority.

| | **Estonia — Business Register (RIK)** | **EU — BRIS / "Find a company"** | **UK — Companies House** | **US — SEC EDGAR** |
| --- | --- | --- | --- | --- |
| What it is | National business register | **Search layer over national registers**, run by the European Commission | National companies register | **Disclosure/filing system for SEC-reporting entities**, not a business register |
| Machine interface | Open-data bulk files; SOAP/XML v6; REST | **None documented** | REST "Public Data API"; Streaming API; Document API | `data.sec.gov` JSON APIs; bulk ZIPs; daily/full indexes |
| Auth | None (open data) / contract + credentials (XML) / contract + API key (REST) | n/a — human web search | Free API key via self-service application registration + account; HTTP Basic, key as username | "These APIs do not require any authentication or API keys to access" |
| Cost | Free under contract; NGO file documents €2 | Free documents only; paid documents priced by the national register | Not stated as free or paid on the pages read | Free |
| Rate limit | 50 000 answers/day per partner; **1 concurrent query**; 20 req/min for document downloads | n/a | **600 requests / 5 minutes per application**; `429` for the remainder of the window | **10 requests/second**; declare a User-Agent |
| Automated access permitted? | **Only** via open data, a signed XML agreement, the autocomplete URL, or written authorisation (terms 2.3) | UNKNOWN — not addressed | Implicitly, via the API; may "ban without notice" applications that exceed or bypass limits | Yes; "automated tool outside of the acceptable policy will be managed" |
| Stable org identifier | `ariregistri_kood` | UNKNOWN — EUID not documented on the pages read | `company_number` | `CIK` ("remain unique to the filer; they are not recycled") |
| Representatives | **Yes, structured** | Named only as an example of filed information in the detail view | **Yes** — officers and PSC endpoints | **No structured dataset** |
| Reps' rights | **Yes** — role code, `exclusiveRightOfRepresentation`, `representationRightGroups`, free-text normal rule and special conditions | UNKNOWN | Partially — `officer_role` enum incl. `person-authorised-to-represent`; no rights text | n/a |
| Effective dates | `algus_kpv` / `lopp_kpv`, `startDate` / `endDate` | UNKNOWN | `appointed_on`, `resigned_on`; PSC `notified_on`, `ceased_on` | n/a |
| Org email | **Yes** — `commMeans` EMAIL | UNKNOWN | **No** (not in the resources read) | **No** |
| Person email | **Field exists**, semantics UNKNOWN | UNKNOWN | **No** | **No** |
| Coverage limit | Estonian legal entities only | Limited-liability companies, their branches, and SEs, in EU + IS, LI, NO | UK registered entities | **Only SEC-reporting filers, funds and individuals making SEC filings** |
| Licence | CC BY 4.0 for open data; contract terms otherwise | UNKNOWN — legal notice not read | **UNKNOWN for API data**; OGL v3.0 covers the gov.uk guidance page; `/terms-of-use` returns 404 | "All Government-created content on sec.gov and EDGAR public filing content are free to access and reuse" |
| Freshness | Open data daily; XML "in real time" | "gathered in real time from the business registers of the Member States" | UNKNOWN on the pages read; Streaming API offers real-time changes | APIs republished ~03:00 ET; bulk ZIPs recompiled nightly |

### 2.1 Three findings that constrain the architecture

**BRIS is not an adapter target.** OFFICIAL SOURCE FACT: BRIS is "part of the Business Registers
Interconnection System (BRIS), set up in line with Directive 2012/17/EU and Commission Implementing
Regulation (EU) 2015/884", the data is "gathered in real time from the business registers of the
Member States", and the documented workflow is a human one — search by number, view details, add
documents to "your basket", "Check out", with documents emailed and downloadable for six days. No
API, web service or bulk interface is documented on any page read. **INFERENCE:** BRIS is valuable
as a *catalogue* — its page carries a per-country table of national register links at
[general-information-find-company_en](https://e-justice.europa.eu/topics/registers-business-insolvency-land/business-registers-search-company-eu/general-information-find-company_en)
— and is unusable as a data source. EU coverage must therefore be built register by register, each
with its own feasibility review. There is no EU-wide shortcut.

**SEC EDGAR must be labelled, not just listed.** OFFICIAL SOURCE FACT: EDGAR holds "disclosure
filings that companies, individuals, and funds make to the SEC"; the pages read describe no
structured officers or directors dataset; person names appear only as free text inside filing
documents such as Forms 3/4/5 and DEF 14A; and the SEC pages are entirely silent on state-registered
businesses. **INFERENCE:** EDGAR cannot serve as a US organization register for B2B discovery. It
covers a small, non-representative slice of US businesses and yields no structured representatives
and no email. **A separate state-level adapter would be necessary for broader US coverage**, and
that is 50+ separate sources with no common interface — the capability catalogue must record US
coverage as `NOT_SUPPORTED` rather than imply a gap that EDGAR fills.

**The UK licence position is genuinely unresolved.** OFFICIAL SOURCE FACT:
`https://developer.company-information.service.gov.uk/terms-of-use` returns HTTP 404, the developer
hub carries no licence link, and the Open Government Licence v3.0 statement found is the standard
GOV.UK page footer on the guidance page — which licenses that page, not the API data. The guidance
page also says the searchable databases "are not intended to be a source for bulk downloads" and
warns that unusually high numbers of daily accesses "may be denied access to these services without
notice". **UNKNOWN: the licence governing reuse of Companies House API data, including officer
personal data, for B2B marketing.** This must be resolved before a UK adapter is implemented, not
during. The unread page most likely to settle it is
[companies-house-data-products](https://www.gov.uk/guidance/companies-house-data-products).

---

## 3. Deliverable 3 — Official source documentation links

All read 2026-12-04 unless marked unread.

**Estonia (RIK)**
- Open data download and datasets — https://avaandmed.ariregister.rik.ee/en/downloading-open-data
- API services introduction, limits, contract — https://avaandmed.ariregister.rik.ee/en/open-data-api/introduction-api-services
- Detailed company data query (SOAP `arireg.detailandmed_v2`) — https://avaandmed.ariregister.rik.ee/en/open-data-api/detailed-company-data-query
- XSD — http://www2.rik.ee/schemas/xtee6/arireg/live/xroad6_detailandmed_v2.xsd *(unread)*
- REST company general data — https://avaandmed.ariregister.rik.ee/en/business-registry-rest-api/company-general-data
- REST company related persons — https://avaandmed.ariregister.rik.ee/en/business-registry-rest-api/company-related-persons
- REST representation rights — https://avaandmed.ariregister.rik.ee/en/business-registry-rest-api/representation-rights
- REST API key authentication — https://avaandmed.ariregister.rik.ee/en/business-registry-rest-api/api-key-authentication
- Terms of service — https://avaandmed.ariregister.rik.ee/en/terms-service
- **Terms of use for the open service (automation prohibition)** — https://www.rik.ee/en/asutusest/kasutustingimused
- **General Conditions for the Use of Inquiry Systems (automation, penalty)** — https://abiinfo.rik.ee/en/general-conditions-use-inquiry-systems-centre-registers-and-information-systems
- Contractual customer / contract application — https://ariregister.rik.ee/eng/contract and .../contract/step1
- Price list — https://ariregister.rik.ee/eng/pricelist
- Open-data licence — https://creativecommons.org/licenses/by/4.0/legalcode
- Data protection conditions — https://abiinfo.rik.ee/en/data-protection-conditions *(unread)*
- Regulation No. 2 of the Minister of Justice, 04.01.2023 — https://www.riigiteataja.ee/akt/119012023001?leiaKehtiv *(unread)*
- WSDL endpoints named in documentation — `https://ariregxmlv6.rik.ee/?wsdl` (production), `https://demo-ariregxmlv6.rik.ee/?wsdl` (test) *(not called)*
- REST OpenAPI — https://ar-rest.rik.ee/openapi.json *(deliberately not retrieved — API host)*

**EU (BRIS)**
- Find a company landing — https://e-justice.europa.eu/489/EN/business_registers__search_for_a_company_in_the_eu
- General information, incl. per-country register links — https://e-justice.europa.eu/topics/registers-business-insolvency-land/business-registers-search-company-eu/general-information-find-company_en
- Business registers in EU countries — https://e-justice.europa.eu/topics/registers-business-insolvency-land/business-registers-eu-countries_en *(unread)*
- Legal notice — https://e-justice.europa.eu/legal-notice_en *(unread)*
- Legal basis: Directive 2012/17/EU; Commission Implementing Regulation (EU) 2015/884
- *(Note: `content_business_registers_at_european_level-105-en.do` returns HTTP 404.)*

**UK (Companies House)**
- Developer guidelines — https://developer.company-information.service.gov.uk/developer-guidelines
- Authorisation — https://developer-specs.company-information.service.gov.uk/guides/authorisation
- Getting started — https://developer-specs.company-information.service.gov.uk/guides/gettingStarted
- Rate limiting — https://developer-specs.company-information.service.gov.uk/guides/rateLimiting
- Public Data API reference — https://developer-specs.company-information.service.gov.uk/companies-house-public-data-api/reference
- Officers list — .../reference/officers/list ; resource schema — .../resources/officerlist?v=latest
- PSC list — .../reference/persons-with-significant-control/list ; resource schema — .../resources/list?v=latest
- PSC `natures_of_control` enumerations — https://github.com/companieshouse/api-enumerations/blob/master/psc_descriptions.yml *(unread)*
- Searching the register (reuse/abuse statements) — https://www.gov.uk/guidance/search-the-companies-house-register
- Data products (likely bulk + licence) — https://www.gov.uk/guidance/companies-house-data-products *(unread — priority gap)*
- Personal information charter — https://www.gov.uk/government/organisations/companies-house/about/personal-information-charter *(unread)*
- OGL v3.0 — https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/
- *(Note: `developer.company-information.service.gov.uk/terms-of-use` returns HTTP 404.)*

**US (SEC EDGAR)**
- Accessing EDGAR data — https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data
- Webmaster FAQ — https://www.sec.gov/about/webmaster-frequently-asked-questions
- EDGAR APIs — https://www.sec.gov/edgar/sec-api-documentation
- Dissemination / permissions policy — https://www.sec.gov/privacy.htm#dissemination *(unread)*
- Identifier mapping files named in documentation: `/files/company_tickers.json`, `/files/company_tickers_exchange.json`, `/files/company_tickers_mf.json`, `/include/ticker.txt`, `/Archives/edgar/cik-lookup-data.txt` *(none retrieved)*

---

## 4. Deliverable 4 — API and bulk-data access comparison

| Dimension | Estonia open data | Estonia XML/REST | UK Public Data API | SEC EDGAR APIs | BRIS |
| --- | --- | --- | --- | --- | --- |
| Shape | bulk files, daily | per-entity query, real time | per-entity query | per-entity query + bulk ZIP | none |
| Prerequisite | accept licence | **signed agreement** | register an application | none | none |
| Marginal cost per call | n/a | €0 | not stated | $0 | n/a |
| Throughput ceiling | whole-file | 50 000/day, 1 concurrent | 600 / 5 min / application | 10 req/s | n/a |
| Automation permitted | **yes, explicitly** | yes, under the agreement | yes, via API | yes, with declared UA | UNKNOWN |
| Carries representatives | **yes** | **yes** | **yes** | no | UNKNOWN |
| Carries representation rights | yes, as text | **yes, partly structured** | role enum only | no | UNKNOWN |
| Carries org email | no | yes | no | no | UNKNOWN |
| Carries person email | no | field exists, semantics UNKNOWN | no | no | UNKNOWN |
| Suited to initial backfill | **yes** — operator recommends it | no — operator directs bulk needs to open data | no — "not intended to be a source for bulk downloads" | yes — bulk ZIPs | no |
| Suited to targeted lookup | no | **yes** | **yes** | yes | no |
| Penalty exposure on misuse | licence terms | **up to €10 000 per violation** | ban without notice | access managed/denied | n/a |

**INFERENCE — the access pattern this implies.** Backfill from bulk where the operator offers and
recommends it (Estonia open data, EDGAR ZIPs), and use per-entity queries only for targeted
verification of a specific organization. That is both the cheapest and the most compliant pattern,
and it matches the operators' own guidance: RIK says to use open data files for initial downloads of
large datasets, and the UK guidance says the searchable databases are not a bulk source.

---

## 5. Deliverable 5 — Legal representative field availability matrix

Status values are the directive's §4 enum, applied to what each source's **documentation** shows.
`NOT_SUPPORTED` means the channel does not carry the field at all; UNKNOWN means the documentation
read does not say.

| Field | Estonia open data | Estonia XML/REST | UK officers | UK PSC | SEC EDGAR | BRIS |
| --- | --- | --- | --- | --- | --- | --- |
| Person full name | VERIFIED_VALUE (person name) | VERIFIED_VALUE (`firstName`, `surnameLegalEntityName`) | VERIFIED_VALUE (`name`, `former_names[]`) | VERIFIED_VALUE (`name`, `name_elements`) | NOT_SUPPORTED (structured) | UNKNOWN |
| Exact registered role | VERIFIED_VALUE (role) | VERIFIED_VALUE (`role`, `roleAsText`) | VERIFIED_VALUE (`officer_role` enum) | VERIFIED_VALUE (`kind` enum) | NOT_SUPPORTED | UNKNOWN |
| Representation rights, normal rule | VERIFIED_VALUE (free text) | VERIFIED_VALUE (`representationRightNormalRulings[].content`) | NOT_SUPPORTED | NOT_SUPPORTED | NOT_SUPPORTED | UNKNOWN |
| Representation rights, special conditions | VERIFIED_VALUE (free text) | VERIFIED_VALUE (`representationRightSpecialConditions`) | NOT_SUPPORTED | NOT_SUPPORTED | NOT_SUPPORTED | UNKNOWN |
| Sole vs joint representation | UNKNOWN | VERIFIED_VALUE (`exclusiveRightOfRepresentation`, `representationRightGroups`) | NOT_SUPPORTED | NOT_SUPPORTED | NOT_SUPPORTED | UNKNOWN |
| Appointment start date | VERIFIED_VALUE (entry date) | VERIFIED_VALUE (`startDate` / `algus_kpv`) | VERIFIED_VALUE (`appointed_on`) | VERIFIED_VALUE (`notified_on`) | NOT_SUPPORTED | UNKNOWN |
| Termination date | VERIFIED_VALUE (end date) | VERIFIED_VALUE (`endDate` / `lopp_kpv`) | VERIFIED_VALUE (`resigned_on`) | VERIFIED_VALUE (`ceased_on`) | NOT_SUPPORTED | UNKNOWN |
| National identity code | **WITHHELD** — removed from open data from 1 Nov 2024 | VERIFIED_VALUE (`identityCode`, `foreignCode`) | WITHHELD — only `date_of_birth` `{month, year}` | WITHHELD — only `{month, year}` | NOT_SUPPORTED | UNKNOWN |
| Date of birth | UNKNOWN | VERIFIED_VALUE (`birthday`) | VERIFIED_VALUE, partial (`{month, year}`) | VERIFIED_VALUE, partial | NOT_SUPPORTED | UNKNOWN |
| Nationality | UNKNOWN | VERIFIED_VALUE (`foreignCodeCountry`) | VERIFIED_VALUE (optional) | VERIFIED_VALUE (optional) | NOT_SUPPORTED | UNKNOWN |
| Occupation / job title | NOT_SUPPORTED | NOT_SUPPORTED | VERIFIED_VALUE (`occupation`, optional) | NOT_SUPPORTED | NOT_SUPPORTED | UNKNOWN |
| Country of residence | UNKNOWN | VERIFIED_VALUE (`aadress_riik`) | VERIFIED_VALUE (optional) | VERIFIED_VALUE (optional) | NOT_SUPPORTED | UNKNOWN |
| Service / correspondence address | UNKNOWN | VERIFIED_VALUE (`address`) | VERIFIED_VALUE (correspondence address) | VERIFIED_VALUE (service address) | NOT_SUPPORTED | UNKNOWN |
| Cross-company person identifier | NOT_SUPPORTED | VERIFIED_VALUE (`identityCode`, and `GET /person/representationRights` searches by person) | VERIFIED_VALUE (`person_number`, optional; `links.officer.appointments`) | **NOT_SUPPORTED** — no PSC person identifier documented | NOT_SUPPORTED | UNKNOWN |
| Nature of control | n/a | n/a | n/a | VERIFIED_VALUE (`natures_of_control`) | NOT_SUPPORTED | UNKNOWN |

**INFERENCE:** only Estonia supports the full LEGAL_REPRESENTATIVE contract of directive §6.A
(official source, exact registered role, representation rights, effective dates). The UK supports
it minus representation-rights wording. EDGAR supports none of it. Any claim of global legal-
representative coverage would be false.

---

## 6. Deliverable 6 — Email field availability matrix

| Source | Organization-level email | Department email | Named personal email | No email |
| --- | --- | --- | --- | --- |
| Estonia open data | not in the documented field lists | — | — | **effectively yes** |
| Estonia XML/REST | **yes** — `commMeans` / `sidevahendid` type `EMAIL` | not distinguished by the register | **field exists** (`email` on `personsOnCard`, `nonCardRelatedPerson`, `buildingAssociationParticipant`); semantics **UNKNOWN** | — |
| UK officers | **no** (not in `officerList`) | — | **no** | **yes** |
| UK PSC | **no** | — | **no** | **yes** |
| SEC EDGAR | **no** | — | **no** | **yes** |
| BRIS | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |

**Rules this matrix forces, and they are not optional:**

1. A registry organization email is an **organization-level** observation only. It never becomes a
   director's personal email. Estonia is the only register that supplies one, and it is a company
   contact channel.
2. The Estonian person-level `email` field is the single case anywhere in these four sources that
   could be a registry-sourced named personal email. Its semantics are UNKNOWN. Until that is
   settled it is modelled as present-but-uninterpretable and never satisfies the named-email gate.
3. A register that returns no email returns `VERIFIED_EMPTY` only when it explicitly states the
   field is absent for that entity; where the channel has no such field at all, the correct status
   is `NOT_SUPPORTED`. Neither may be rendered to a reviewer as "this organization has no email".
4. No register of the four supplies a *department* mailbox classification. Department-versus-named
   classification therefore remains entirely our own deterministic job, per
   [the mailbox gate](AI99_B2B_ORGANIZATION_ARCHITECTURE_PROPOSAL.md) §3.2.
5. The existing prohibitions stand unchanged: no inference from name plus domain, no DNS/MX as proof
   of individual ownership.

---

## 7. Deliverable 7 — Registry adapter TypeScript interface proposal

Design intent: expose **capabilities**, never pretend registers are uniform, and make it impossible
at the type level to read a value without reading its status and provenance.

```ts
// ---------------------------------------------------------------------------
// Field-level provenance. The directive's six states are mutually exclusive.
// ---------------------------------------------------------------------------
export type FieldStatus =
  | "VERIFIED_VALUE"   // the register answered with a value
  | "VERIFIED_EMPTY"   // the register explicitly asserts there is no value
  | "WITHHELD"         // a value exists but is legally restricted or redacted
  | "UNAVAILABLE"      // retrieval failed, timed out, or was refused
  | "STALE"            // older than this register's declared freshness contract
  | "NOT_SUPPORTED";   // this register/channel does not carry this field at all

export type RegistryAccessChannel =
  | "OPEN_DATA_BULK" | "REGISTRY_REST" | "REGISTRY_SOAP"
  | "MANUAL_PORTAL_ONLY" | "UNAVAILABLE";

export interface FieldRestriction {
  /** Stable code, e.g. "EE_OPEN_DATA_NO_PERSONAL_ID", "UK_DOB_MONTH_YEAR_ONLY". */
  readonly code: string;
  /** URL of the operator statement that imposes it. */
  readonly sourceUrl: string;
}

export interface FieldProvenance {
  readonly status: FieldStatus;
  readonly jurisdiction: string;        // ISO 3166-1 alpha-2, e.g. "EE"
  readonly registerCode: string;        // e.g. "EE_ARIREGISTER"
  readonly channel: RegistryAccessChannel;
  /** Stable source record locator. Never a model-generated URL. */
  readonly sourceLocator: string | null;
  /** When WE observed it. ISO-8601 UTC, millisecond precision. */
  readonly observedAt: string;
  /** The register's own effective/as-of timestamp, when it supplies one. */
  readonly registerAsOf: string | null;
  /** SHA-256 over the canonical field claim, for conflict-safe comparison. */
  readonly evidenceDigest: string;
  readonly restriction: FieldRestriction | null;
}

/**
 * INVARIANT: `value` is non-null ONLY when status === "VERIFIED_VALUE".
 * Every other status carries `value: null`, so a missing, withheld, stale or
 * unsupported field can never be read as a verified empty value by accident.
 */
export interface RegistryField<T> {
  readonly value: T | null;
  readonly provenance: FieldProvenance;
}

/**
 * Collections need their own shape: an empty array is a CLAIM, not an absence.
 * INVARIANT: items is `[]` only for "VERIFIED_EMPTY"; `null` for every status
 * other than "VERIFIED_VALUE" or "VERIFIED_EMPTY".
 */
export interface RegistryCollection<T> {
  readonly items: readonly T[] | null;
  readonly provenance: FieldProvenance;
  /** True only when the register positively asserts the set is complete. */
  readonly completeAsserted: boolean;
}

// ---------------------------------------------------------------------------
// Capability declaration. Published per adapter and version-pinned, so a
// coverage claim is always checkable against what the adapter says it can do.
// ---------------------------------------------------------------------------
export type RegistryFieldKey =
  | "organizationName" | "legalForm" | "entityStatus" | "registeredAddress"
  | "activityClassification" | "incorporationDate" | "vatIdentifier"
  | "organizationEmail" | "organizationPhone" | "organizationWebsite"
  | "legalRepresentatives" | "representationRights"
  | "representativeEffectiveDates" | "representativeNationalIdentityCode"
  | "representativeDateOfBirth" | "representativePersonEmail"
  | "crossCompanyPersonIdentifier";

export interface RegistryCapability {
  readonly capabilityVersion: string;      // e.g. "ee-ariregister-capability-v1"
  readonly jurisdiction: string;
  readonly registerCode: string;
  readonly registerDisplayName: string;
  readonly operator: string;
  readonly channel: RegistryAccessChannel;
  /** Entity types this register issues identifiers for, in its own vocabulary. */
  readonly supportedEntityTypes: readonly string[];
  readonly search: {
    readonly byRegistryIdentifier: boolean;
    readonly byName: boolean;
    readonly byPersonName: boolean;
    /** Free-text or faceted discovery search, as opposed to exact lookup. */
    readonly byCriteria: boolean;
  };
  /** Per-field support. A key absent from this map is NOT_SUPPORTED. */
  readonly fields: Readonly<Partial<Record<RegistryFieldKey, FieldStatus>>>;
  readonly access: {
    readonly contractRequired: boolean;
    readonly credentialKind: "NONE" | "API_KEY" | "USERNAME_PASSWORD" | "BEARER_TOKEN";
    readonly automatedAccessPermitted: boolean | "UNKNOWN";
    /** The operator statement that establishes the line above. */
    readonly automatedAccessSourceUrl: string | null;
    readonly maxRequestsPerWindow: number | null;
    readonly windowSeconds: number | null;
    readonly maxConcurrentRequests: number | null;
    readonly maxResponsesPerDay: number | null;
    readonly monetaryCostCentsPerCall: number | null; // 0 = free, null = UNKNOWN
    readonly penaltyExposureNote: string | null;
  };
  readonly licence: {
    readonly name: string | null;          // null = UNKNOWN, never assumed open
    readonly url: string | null;
    readonly attributionRequired: boolean | "UNKNOWN";
    readonly bulkUseRestricted: boolean | "UNKNOWN";
    readonly marketingReusePermitted: boolean | "UNKNOWN";
  };
  readonly freshness: {
    readonly mode: "REAL_TIME" | "DAILY_BATCH" | "PERIODIC" | "UNKNOWN";
    readonly maxAcceptableAgeSeconds: number | null; // drives STALE
  };
  readonly personalData: {
    readonly exposedFields: readonly RegistryFieldKey[];
    readonly retentionObligationNote: string | null;
    readonly deletionObligationNote: string | null;
  };
  /** Honest coverage statement. Never implied, always written down. */
  readonly coverageLimitations: readonly string[];
  readonly lastTermsReviewAt: string;      // ISO-8601 date of our last review
  readonly adapterPolicyVersion: string;
}

// ---------------------------------------------------------------------------
// Adapter. Read-only by construction: there is no write operation.
// ---------------------------------------------------------------------------
export type RegistryOutcome<T> =
  | { readonly kind: "FOUND"; readonly record: T }
  | { readonly kind: "NOT_FOUND"; readonly code: string }
  | { readonly kind: "ACCESS_DENIED"; readonly code: string }
  | { readonly kind: "RATE_LIMITED"; readonly retryAfterSeconds: number | null }
  | { readonly kind: "NOT_SUPPORTED"; readonly code: string }
  | { readonly kind: "SOURCE_UNAVAILABLE"; readonly code: string };

export interface RegistrySearchCriteria {
  readonly registryIdentifier?: string;
  readonly organizationName?: string;
  readonly entityTypes?: readonly string[];
  readonly maxResults: number;            // adapter clamps to its own ceiling
}

export interface RegistryAdapter {
  readonly capability: RegistryCapability;
  /** Pure: does the adapter support this request at all? No I/O. */
  supports(criteria: RegistrySearchCriteria): boolean;
  searchOrganizations(
    criteria: RegistrySearchCriteria,
    ctx: RegistryCallContext,
  ): Promise<RegistryOutcome<readonly NormalizedRegistryRecord[]>>;
  getOrganization(
    identifier: NormalizedRegistryIdentifier,
    ctx: RegistryCallContext,
  ): Promise<RegistryOutcome<NormalizedRegistryRecord>>;
  getLegalRepresentatives(
    identifier: NormalizedRegistryIdentifier,
    ctx: RegistryCallContext,
  ): Promise<RegistryOutcome<RegistryCollection<LegalRepresentativeRecord>>>;
}

export interface RegistryCallContext {
  /** Owner/workspace scope, so every call is attributable to a tenant. */
  readonly workspaceId: string;
  readonly ownerId: string;
  /** Immutable approval envelope this call is drawn against. */
  readonly approvalId: string;
  /** Serialization token; required where the register caps concurrency at 1. */
  readonly registerLeaseToken: string;
  readonly observedAt: string;
  readonly signal: AbortSignal;
}
```

Three deliberate properties worth a reviewer's attention. `supports()` is pure and I/O-free, so an
unsupported jurisdiction is rejected without a call. There is no `enrich()` and no free-text
method, so an adapter cannot become a general scraper. `registerLeaseToken` is mandatory rather
than optional because Estonia's documented limit is one concurrent query per contract partner — a
constraint that cannot be met by rate limiting alone.

---

## 8. Deliverable 8 — Normalized registry record contract

```ts
export interface NormalizedRegistryIdentifier {
  readonly jurisdiction: string;          // "EE"
  readonly registerCode: string;          // "EE_ARIREGISTER"
  readonly entityType: string;            // register's own vocabulary, e.g. "OÜ"
  /** Exactly as the register issued it, never reformatted. */
  readonly sourceIdentifier: string;
  /** Deterministic, documented normalization. Digits-only for EE/UK codes. */
  readonly normalizedIdentifier: string;
  /** Which normalization rule produced the value above. */
  readonly normalizationPolicyVersion: string;
}

export interface NormalizedRegistryRecord {
  readonly recordVersion: "b2b-registry-record-v1";
  readonly identity: NormalizedRegistryIdentifier;
  /** SHA-256 over the composite identity. See deliverable 9. */
  readonly organizationRegistryKey: string;

  readonly organizationName: RegistryField<string>;
  readonly alternativeNames: RegistryCollection<string>;
  readonly legalForm: RegistryField<{ code: string; text: string }>;
  readonly entityStatus: RegistryField<{ code: string; text: string }>;
  readonly registeredAddress: RegistryField<PostalAddress>;
  readonly activityClassification: RegistryCollection<ActivityCode>;
  readonly incorporationDate: RegistryField<string>;
  readonly vatIdentifier: RegistryField<string>;

  /** Organization-level only. NEVER a person's mailbox. */
  readonly organizationEmail: RegistryField<string>;
  readonly organizationPhone: RegistryField<string>;
  /** A register-declared website is a CLAIM; it is corroborated separately. */
  readonly declaredWebsite: RegistryField<string>;

  readonly legalRepresentatives: RegistryCollection<LegalRepresentativeRecord>;

  readonly retrieval: {
    readonly channel: RegistryAccessChannel;
    readonly sourceLocator: string | null;
    readonly observedAt: string;
    readonly registerAsOf: string | null;
    /** SHA-256 over the canonical normalized record, for conflict-safe dedup. */
    readonly recordDigest: string;
    readonly capabilityVersion: string;
    readonly adapterPolicyVersion: string;
  };
  /** Field keys the adapter could not supply, with their reason. */
  readonly limitations: readonly { field: RegistryFieldKey; status: FieldStatus }[];
}

export interface LegalRepresentativeRecord {
  readonly fullName: RegistryField<string>;
  readonly nameElements: RegistryField<{ given: string | null; family: string | null }>;
  /** Verbatim registered role. Never rewritten, never mapped away. */
  readonly registeredRoleCode: RegistryField<string>;
  readonly registeredRoleText: RegistryField<string>;
  readonly representationRights: RegistryField<{
    /** Register's own wording. Free text in every source examined. */
    readonly normalRuleText: string | null;
    readonly specialConditionsText: string | null;
    /** Structured where the register supplies it (Estonia REST only). */
    readonly soleRepresentation: boolean | null;
    readonly jointRepresentationGroups: readonly string[] | null;
  }>;
  readonly appointedOn: RegistryField<string>;
  readonly terminatedOn: RegistryField<string>;
  /** Partial by law in UK/EE open data. Status carries WITHHELD where so. */
  readonly dateOfBirth: RegistryField<{ year: number; month: number; day: number | null }>;
  readonly nationality: RegistryField<string>;
  readonly countryOfResidence: RegistryField<string>;
  readonly serviceAddress: RegistryField<PostalAddress>;
  /** National identity code. WITHHELD in EE open data since 2024-11-01. */
  readonly nationalIdentityCode: RegistryField<string>;
  readonly crossCompanyPersonIdentifier: RegistryField<string>;
  /** Registry-sourced person email. Semantics UNKNOWN in EE; see §6 rule 2. */
  readonly registryPersonEmail: RegistryField<string>;
  readonly provenance: FieldProvenance;
  readonly evidenceDigest: string;
}
```

`PostalAddress` and `ActivityCode` are ordinary bounded value objects and are omitted for brevity.

---

## 9. Deliverable 9 — Registry identity and cross-register deduplication rules

### 9.1 Primary key

Per the accepted CTO amendment §12.2:

```
organizationRegistryKey = SHA256([
  "b2b-registry-identity-v1", jurisdiction, registerCode, entityType,
  normalizedRegistryIdentifier
])
```

Both the exact `sourceIdentifier` and the `normalizedIdentifier` are persisted, with the
`normalizationPolicyVersion` that produced the latter, so a normalization-rule change is detectable
rather than silent.

### 9.2 Rules

1. A registry identifier is unique **only within its issuing register and jurisdiction**. Global
   uniqueness is never assumed.
2. Same `organizationRegistryKey` ⇒ the same organization. This is the only automatic merge in the
   system.
3. **Never merge** on: similar names; identical or shared website or domain; similar addresses; AI
   confidence; search-result similarity. Each of these is explicitly forbidden by directive §5, and
   each has a concrete failure mode — a domain can host several legal entities, and a shared office
   address is routine.
4. Different registry keys that appear to describe one organization ⇒ `REVIEW_REQUIRED`, with both
   identifiers retained and neither rewritten.
5. Cross-register mapping is recorded as **evidence, not as identity**: a
   `RegistryIdentityMapping` carries both `organizationRegistryKey`s, a `mappingEvidenceKind`
   (`REGISTER_DECLARED_CROSS_REFERENCE` | `SHARED_STATUTORY_IDENTIFIER` | `HUMAN_REVIEWED`), the
   source locator, observed time and digest. `mappingEvidenceKind` deliberately has no
   `INFERRED_FROM_SIMILARITY` member — the type system refuses to express a similarity merge.
6. An organization with no suitable register or no lawful access path is persisted as
   `UNREGISTERED_OR_REGISTRY_UNAVAILABLE`. It is never silently upgraded to registry-verified, and
   a provider citation alone cannot promote it.
7. The website host identity from the earlier proposal survives only as a **secondary attribute and
   collision signal**. It is not the organization's identity, and a register-declared website is a
   claim that still requires independent corroboration.
8. A changed `recordDigest` for the same registry key is a **change event**, not a new organization.

---

## 10. Deliverable 10 — Legal representative and commercial decision-maker evidence contracts

The two are separate contracts over separate sources, and a person may satisfy both independently.
Neither implies the other: a registered board member is not automatically the buyer, and a
commercial title is not proof of legal authority.

### 10.1 Contract A — `LEGAL_REPRESENTATIVE`

Required, all of:

| Requirement | Satisfied by |
| --- | --- |
| Official registry source | `registerCode` + `jurisdiction` + `channel` ∈ {`OPEN_DATA_BULK`, `REGISTRY_REST`, `REGISTRY_SOAP`} |
| Exact registered role | `registeredRoleCode` + `registeredRoleText`, verbatim |
| Representation rights | `representationRights`, with `NOT_SUPPORTED` recorded where the register has none |
| Effective dates where available | `appointedOn` / `terminatedOn`, status-tagged |
| Observation timestamp | `observedAt`, plus `registerAsOf` where supplied |
| Evidence digest | SHA-256 over version, registry key, comparable name, verbatim role, rights text, dates, source locator |

Prohibited: a provider-citation or web-page source; any role text we rewrote; an inferred
representation right; promotion of a person whose only evidence is a model assertion. A
`MANUAL_PORTAL_ONLY` channel can never satisfy this contract, because it cannot be lawfully
automated.

### 10.2 Contract B — `COMMERCIAL_DECISION_MAKER` / `OPERATIONAL_DECISION_MAKER`

Unchanged from the accepted architecture, and still governed by R-1:

| Requirement | Satisfied by |
| --- | --- |
| Organization's own independently verified official website | `affiliationSourceUrl` host equals the corroborated organization host |
| Exact name and job title | verbatim from that document |
| Explicit organization affiliation | the person is named on the organization's own host |
| Source URL | the independently retrieved URL, separate from any provider citation |
| Evidence digest | SHA-256 over version, host, comparable name, verbatim title, resolved URL, matched form |

Prohibited: a third-party directory, member page, aggregator or marketplace as the person source;
a registry role used as a commercial title; a commercial title used as evidence of legal authority.

### 10.3 Role dimensions are independent columns, not one enum

A person record carries both `legalRepresentativeEvidence` and `commercialRoleEvidence`, each
nullable and each with its own provenance and digest. Modelling them as one `role` field would make
the conflation the directive forbids structurally possible. Beneficial ownership is out of scope and
has no field.

---

## 11. Deliverable 11 — Budget and quota implications

### 11.1 The headline

**INFERENCE, and the most consequential cost finding of this phase:** registry calls are not
provider-billable. Estonia is free under contract, Companies House publishes no price for its Public
Data API, EDGAR is free and unauthenticated, and Estonian open data is free under CC BY 4.0. A
registry-first engine therefore shifts organization identity and legal-representative discovery off
the paid LLM path almost entirely. Provider spend would be confined to candidate discovery and to
the commercial-decision-maker stage, which reads public pages rather than calling a priced model.

### 11.2 What the existing ledger does and does not cover

CODE-CONFIRMED FACT: `reserveOwnerSpend` / `settleOwnerSpend`
([research-budget.js:55-144](../server/research-budget.js#L55-L144)) require
`worstCaseCents >= 1` and take an owner row lock; a zero-cost call cannot be expressed as a
reservation. CODE-CONFIRMED FACT: `requireResearchPriceEnvelope`
([research-price-policy.js:237](../server/research-price-policy.js#L237)) fails closed for any
unregistered `provider:model`.

**INFERENCE:** registry calls must be governed by **non-monetary ceilings**, in the same way the
existing approval envelope already bounds non-billable page reads via `maxEmailInspectionPages`
(CODE-CONFIRMED FACT: [research-full-run-contract.js:7-41](../server/research-full-run-contract.js#L7-L41)).
The B2B approval envelope therefore needs, alongside its monetary stage ceilings:
`maxRegistryLookups`, `maxRegistryRepresentativeQueries` and `maxOpenDataRefreshes`, each a count
with no cents attached, and each still immutable in the approval.

### 11.3 Per-register governance the existing quota module cannot provide

CODE-CONFIRMED FACT: the existing pacing and concurrency constants are owner/workspace-scoped and
provider-shaped — `RESEARCH_MIN_DISPATCH_INTERVAL_MS = 35_000`,
`RESEARCH_MAX_WORKSPACE_CONCURRENCY = 5`, `RESEARCH_LEASE_SECONDS = 120`
([research-quota.js:158,10,12](../server/research-quota.js#L158)).

**INFERENCE:** these are the wrong shape for registers, in both directions. A 35-second minimum
dispatch interval would make 600 requests per 5 minutes unreachable, and workspace-level concurrency
of 5 would breach Estonia's documented limit of one concurrent query per contract partner. Registry
pacing must be keyed on the **register and the contract**, not on the workspace, because the
operator's limit is per contract partner and is shared across every workspace we serve. That is a
genuine new primitive: a `RegistryContractLease` serializing per `registerCode`, plus a daily
response counter per register.

### 11.4 "Free" is not "no financial exposure"

OFFICIAL SOURCE FACT: RIK General Conditions clause 10.3 permits a contractual penalty of up to
€10 000 per violation, and clause 6.6 prohibits automated tools outside a signed XML-services
agreement. OFFICIAL SOURCE FACT: Companies House reserves the right "to ban without notice
applications that regularly exceed or attempt to bypass the rate limits."

**INFERENCE:** the financial risk in registry access is compliance risk, not per-call cost. The
rate-limit enforcement therefore has to be a hard local gate that refuses to dispatch, not a
best-effort pacing hint — exceeding a documented limit is the expensive event, and it is bounded by
€10 000 per violation in Estonia's case.

### 11.5 Transport — a CODE-CONFIRMED gap

CODE-CONFIRMED FACT: `pinnedHttps` ([research-public-pages.js:51-117](../server/research-public-pages.js#L51-L117))
is `method: "GET"` only, sends a fixed header set with no authorization header, accepts only
`text/html` / `text/plain`, caps at 512 KiB, and is reached only through a robots-gated reader.
CODE-CONFIRMED FACT: `trustedResearchPost` ([ai-research.js:52-59](../server/ai-research.js#L52-L59))
POSTs `application/json` and parses `response.json()`, with no DNS pinning, no byte cap and no host
allowlist.

**INFERENCE:** neither existing transport can carry registry access. The page reader cannot POST
SOAP or send credentials, and sending credentials through a robots-gated public-page reader would be
wrong in principle. The provider POST client has no SSRF protection and no XML support. A registry
adapter therefore needs a **third, separately security-reviewed transport**: host-allowlisted,
DNS-pinned, byte-capped, credential-carrying, supporting both JSON and XML bodies, with per-register
pacing enforced before dispatch. That is new code with a real security surface, and it belongs in
its own PR with its own review — not folded into an adapter.

---

## 12. Deliverable 12 — Recommended implementation order for Phase 3a

Phase 3a remains deterministic and offline. Nothing below performs I/O.

| # | Slice | Contents | Why here |
| --- | --- | --- | --- |
| 1 | Field-status primitives | `FieldStatus`, `RegistryField`, `RegistryCollection`, `FieldProvenance`, digest helpers | Everything else depends on these, and the "never convert missing into empty" invariant is tested once, here |
| 2 | Registry identity normalization | `NormalizedRegistryIdentifier`, `organizationRegistryKey`, EE and UK identifier normalizers, `normalizationPolicyVersion` | The primary key; no record can be built without it |
| 3 | Capability catalogue | `RegistryCapability` records for EE open data, EE XML/REST, UK, EDGAR, BRIS (`MANUAL_PORTAL_ONLY`), each with the §2 facts and `coverageLimitations` | Makes coverage a reviewable artifact; also the place where "no US state coverage" is written down |
| 4 | Normalized record contract | `NormalizedRegistryRecord`, `LegalRepresentativeRecord`, canonical digest | Depends on 1-3 |
| 5 | Cross-register identity rules | `classifyRegistryIdentity`, `RegistryIdentityMapping`, collision → `REVIEW_REQUIRED` | Depends on 2; the type deliberately cannot express a similarity merge |
| 6 | Offline fixture parsers | EE open-data row → record; EE SOAP sample → record; UK officers/PSC sample → record; all from **hand-written fixtures**, no retrieved data | Proves the contract against real response shapes without any live access |
| 7 | Role separation | `LEGAL_REPRESENTATIVE` vs commercial-role evidence contracts, verbatim role preservation, independent columns | Depends on 4 |
| 8 | Mailbox classes + Organization JSON-LD | the §3.2 gate including `ROLE_ALIAS`; `explicitJsonLdOrganization` (closed decision: in Phase 3a) | Independent of 1-7; unblocks the email contract |

Tests per slice: positive, negative, malformed and ambiguous. Specifically required — every
`FieldStatus` round-trips and only `VERIFIED_VALUE` carries a value; `VERIFIED_EMPTY` on a
collection yields `[]` while `UNAVAILABLE` and `NOT_SUPPORTED` yield `null`; an EE open-data record
reports `nationalIdentityCode` as `WITHHELD` and never as empty; a UK `date_of_birth` of
`{month, year}` never materializes a day; two different registry keys sharing a name, a domain and
an address do **not** merge; a cross-register mapping without evidence is rejected; a
`MANUAL_PORTAL_ONLY` capability cannot satisfy Contract A.

**Explicitly deferred past Phase 3a:** the registry transport (§11.5), any adapter that performs
I/O, persistence and migrations, the RIK contract application, any Companies House application
registration, and any live call to any register.

### 12.1 Sequencing recommendation for live access, when it is eventually authorized

**INFERENCE.** Estonia open data first: it is the only path that is simultaneously zero-cost,
contract-free, explicitly automation-permitted, licensed (CC BY 4.0), and carrying both organization
identity and registry-card representatives with roles, dates and representation-rights text. It
validates the whole contract end to end with no contractual or penalty exposure. Only then is the
RIK agreement worth applying for, to add real-time lookup and the structured representation-rights
fields. Companies House should wait on the licence question in §2.1 being answered. EDGAR is
low-value for this engine and should be scheduled last, if at all.

---

## 13. Unresolved access restrictions and open questions

| # | Question | Status | Why it matters |
| --- | --- | --- | --- |
| 1 | What licence governs reuse of **Companies House API** data, including officer personal data, for B2B marketing? | **UNKNOWN** — `/terms-of-use` is HTTP 404; the OGL v3.0 statement found covers the gov.uk page, not the API | Blocks a UK adapter. Next source: [companies-house-data-products](https://www.gov.uk/guidance/companies-house-data-products) |
| 2 | Is the Estonian person-level `email` field a personal mailbox or a repeated company address? | **UNKNOWN** | Decides whether any registry-sourced named email can ever exist |
| 3 | Does BRIS expose any machine interface anywhere? | **UNKNOWN** — none documented on the pages read | Decides whether EU coverage is per-country only |
| 4 | Is beneficial-owner data still published as Estonian open data after 10 July 2026? | **UNKNOWN** — third-party claim, unconfirmed on RIK pages | Out of scope this phase; relevant only if scope later changes |
| 5 | Does any fee apply above Estonia's 50 000 answers/day? | **UNKNOWN** | Affects the cost model at scale |
| 6 | Exact nullability and types of EE REST and UK fields | **UNKNOWN** — machine specs deliberately not retrieved | Affects the record contract's optionality; resolvable by reading the OpenAPI/Swagger documents once that is authorized |
| 7 | Is automated B2B **marketing** reuse of registry personal data lawful in each jurisdiction? | **UNKNOWN** — no operator page states a permission or a prohibition | A legal question, not a technical one. Needs legal input before any accepted B2B contact is sourced from a register |

Question 7 deserves emphasis. Every source examined says something about GDPR or personal data, and
none of them authorizes marketing reuse. Public availability of a director's name in a register is
not a lawful basis for contacting them, and this phase has found no operator statement that supplies
one. That is a gate before the first accepted registry-sourced contact, not before sending.

---

## 14. Phase 2R restriction compliance

| Restriction | Compliance |
| --- | --- |
| No live registry API requests | None made. The EE OpenAPI and UK Swagger documents were deliberately left unretrieved because they are served by API hosts |
| No web scraping | None. Only operator documentation pages were read |
| No automated portal extraction | None. No portal search was run; no company record was retrieved from any register |
| No bulk data downloads | None. No open-data file, bulk ZIP, index or mapping file was downloaded |
| No account registration | None |
| No contract acceptance | None. No licence was accepted; the RIK contract application was not started |
| No API key creation | None |
| No paid requests | None |
| No runtime implementation | None. No file under `server/` was created or modified |
| No database/schema modifications, no migrations | None. `prisma/schema.prisma` is unchanged from the baseline |
| No merge, deployment, campaign execution, email sending | None |

---

## 15. Handoff

**Original Phase 2R handoff HEAD:** `4d965191b5de94b73d25be2033a9fe4819db25c0`.
**Original Phase 2R changes:** this feasibility report was added; the architecture proposal and
decision record were also updated in the same PR.
**CTO review:** see §16. Phase 2R is accepted; Phase 3a deterministic offline implementation is
authorized with the mandatory contract corrections in §16.2.
**Current PR HEAD after CTO documentation amendments:** see PR #217. The ADR's former domain-first
D-3 and open decision list have been reconciled with registry-first identity.
**Tests:** the original Phase 2R exact HEAD passed all three documentation CI workflows. The
subsequent CTO documentation amendments require their own fresh exact-HEAD CI; no result is
claimed here.
**Still not authorized:** RIK contract application, Companies House registration, registry
transport, live registry access, personal-data ingestion for outreach, persistence/API, paid
provider execution, merge or deployment.


---

## 16. CTO review and Phase 2R acceptance — 2026-12-04

**Decision: PHASE 2R ACCEPTED. PHASE 3A OFFLINE IMPLEMENTATION AUTHORIZED WITH THE CONTRACT CORRECTIONS BELOW.**

The review was performed against PR #217 exact HEAD `4d965191b5de94b73d25be2033a9fe4819db25c0`. The three documentation CI workflows (domain, public-staging, validate) completed successfully. No runtime, schema, test or migration changes were present in Phase 2R.

### 16.1 Seven open items — CTO disposition

| # | Open item | CTO disposition |
|---|---|---|
| 1 | Companies House API data licence | **OPEN / UK ADAPTER BLOCKED.** Read the official data-products and personal-information charter guidance as documentation research only. No UK adapter capability may be marked production-usable until API data reuse rights, including officer personal data, are established. |
| 2 | Meaning of Estonian person-level `email` | **UNKNOWN / NOT ELIGIBLE.** Keep the field present-but-uninterpretable; it must not satisfy named-person email evidence. No live query is authorized to resolve it. |
| 3 | BRIS machine interface | **NOT SUPPORTED FOR IMPLEMENTATION** on current evidence. Record that no machine interface is documented; do not claim none can exist universally. Reopen only on new official technical evidence. |
| 4 | Estonian beneficial-owner open-data status | **OUT OF SCOPE.** Do not collect, model or implement beneficial ownership in Phase 3a. |
| 5 | Estonia charges above 50,000 answers/day | **UNKNOWN / HARD CEILING.** Do not design on the assumption that higher volume is available or free. A future adapter must fail closed at the documented ceiling unless a new official authorization establishes otherwise. |
| 6 | Exact EE REST / UK field nullability and types | **OPEN / NO LIVE SPEC FETCH.** Phase 3a may use only documented fields and synthetic fixtures with explicit optionality. Do not invent nullability. Retrieval of machine specs from API hosts requires separate authorization. |
| 7 | Lawful basis for B2B marketing reuse of registry personal data | **LEGAL GATE / NO PERSONAL-DATA INGESTION OR CONTACT ACCEPTANCE.** Public availability, CC BY 4.0 or a registry access agreement does not itself establish a GDPR lawful basis or permission for direct marketing. Obtain jurisdiction-specific legal review before collecting, enriching, scoring, retaining or using real registry-sourced personal data for outreach. This gate applies before processing/ingestion, not merely before a contact is accepted or an email is sent. |

The Phase 2R report's phrase "exactly two lawful automated paths" is narrowed for engineering purposes: the two scalable paths relevant to our proposed integration are Estonia open-data bulk access and contracted registry API/XML access. The operator terms also enumerate the autocomplete and written-authorization exceptions; these are not to be repurposed as general bulk or discovery interfaces. Do not represent the two integration paths as an exhaustive list of every legal exception in the operator terms.

### 16.2 Accepted contracts with required corrections

**Accepted:** field-level provenance, explicit field status, jurisdiction-qualified registry identity, cross-register collision review, independent legal/commercial role evidence, mailbox separation, and provider-neutral capability-driven adapters.

Before or during Phase 3a, make these corrections in the type contract and tests:

1. **Capability state is not observation state.** `RegistryCapability.fields` must not use `FieldStatus` values such as `VERIFIED_VALUE` or `VERIFIED_EMPTY`. Introduce a separate capability enum (for example `SUPPORTED`, `NOT_SUPPORTED`, `CONDITIONAL`, `UNKNOWN`) and keep per-record `FieldStatus` exclusively for observations.
2. **Identity hashing must be unambiguous.** Define the exact canonical byte representation of the identity tuple before hashing (prefer a canonical JSON tuple or length-prefixed UTF-8 fields), version it, and add fixed test vectors. Delimiter concatenation without escaping/length boundaries is prohibited.
3. **Person-search capability must match the request contract.** `RegistryCapability.search.byPersonName` currently has no corresponding person-name field in `RegistrySearchCriteria`. Either add a typed field and specify the semantics, or remove that capability from this organization-search adapter contract. Do not leave an advertised capability that cannot be invoked.
4. **Preserve prior observations.** The invariant that non-`VERIFIED_VALUE` states expose no current value is accepted as fail-closed. However, a `STALE` or `UNAVAILABLE` refresh must not erase the last successfully observed value/evidence from history. Model current observation and last-known historical observation separately, or provide an append-only observation envelope. Add tests proving a failed refresh cannot destroy prior evidence.
5. **Evidence digest canonicalization.** Specify the canonical serialization, included fields, version/domain separator and null/empty distinction for field and record digests. Add deterministic test vectors; never hash ambiguous string concatenations.
6. **Access lease trust boundary.** `registerLeaseToken` is not authorization merely because it appears in `RegistryCallContext`. The eventual transport/service must issue, validate, fence and release the lease server-side, keyed by register plus contract identity. Phase 3a only defines the type/contract; it must not implement live leasing.
7. **Synthetic-only fixtures.** Use synthetic organizations and synthetic people only. No real registry records, personal identifiers, real personal emails or downloaded open-data samples may enter tests or fixtures in Phase 3a.

The legal-representative and commercial-decision-maker contracts remain separate independent evidence dimensions. A registry role must never be promoted into a commercial role, and an official-site title must never be promoted into legal authority.

### 16.3 Phase 3a authorization

Authorized scope:

- Field status and field provenance primitives.
- Capability catalogue types and synthetic capability records.
- Registry identity normalization and fixed test vectors.
- Normalized registry record and legal representative contracts.
- Cross-register mapping classification and collision outcomes.
- Organization JSON-LD extraction from offline synthetic HTML/JSON-LD fixtures.
- Registry-versus-official-website evidence classification.
- Legal-role versus commercial-role separation.
- Mailbox classes and deterministic evidence gates, with synthetic fixtures.
- Unit tests for positive, negative, malformed, ambiguous, stale and unavailable cases.
- Documentation of explicit unsupported jurisdictions and fields.

Strictly not authorized:

- Any live registry/API/portal request or API-host specification retrieval.
- Scraping, bulk download or real-world data fixtures.
- Registry transport implementation.
- Account, licence or contract registration/acceptance.
- Database schema, migrations, persistence or API endpoints.
- Candidate changes or human-acceptance lifecycle changes.
- Provider calls, paid execution, email verification against real people, campaign execution or sending.
- Merge, deployment, staging activation or production release.

### 16.4 Required handoff

Submit a separate implementation PR with:

- Exact baseline and HEAD.
- File-by-file scope.
- Type-level contracts and canonicalization test vectors.
- Synthetic fixtures only, with fixture provenance stated.
- Tests for every invariant in §16.2.
- Confirmation that `server/` runtime dispatch, `prisma/`, migrations, Candidate, B2C flows and provider execution remain untouched.
- Exact-HEAD CI evidence.

**Phase 3a is authorized. Phase 3b persistence/API, registry transport, live access, legal approval, provider execution, staging, merge and deployment remain HOLD.**


---

## 17. CTO amendment — USA primary market, all 50 states with progressive coverage

**Decision accepted: 2026-12-04.** This section supersedes any earlier Estonia-first implementation priority in this report and its Phase 3a plan. Registry-first and global-adapter principles remain unchanged.

### 17.1 Market and coverage decision

- Primary commercial market: **United States**.
- Required target coverage: **all 50 states**, delivered progressively.
- The architecture must support state-specific registries and state-specific source capability, terms, access, pricing, rate limits, data fields and freshness.
- This is not a requirement to launch 50 live adapters simultaneously.
- DC and territories are not included in the initial 50-state acceptance target; model them as future jurisdictions without treating them as one of the 50 states.
- Estonia becomes a secondary reference jurisdiction, not the first commercial-market adapter.
- EU/UK remain later expansion targets; UK remains blocked by the unresolved data-licensing issue recorded in §16.

### 17.2 US registry model

There is no single state-level company register that provides authoritative coverage for all US entities. The system must model each issuing state agency/register independently.

A registry identity is qualified by:

`jurisdictionState + issuingRegisterCode + entityType + normalizedStateEntityIdentifier`

Do not use EIN as the universal primary key. EIN is not guaranteed to be present in public state records, is not a substitute for the state entity identifier, and must not be inferred or collected from restricted/non-public sources.

A legal entity may:
- be formed in one state;
- register as a foreign entity in one or more other states;
- change status or name;
- have multiple state registry records representing the same underlying legal entity.

Therefore:
- preserve each state registry identity independently;
- model foreign qualification/registration as a separate registry record and an evidenced relationship;
- never merge records solely by name, address, registered agent, website, EIN-like string or model confidence;
- cross-state mapping requires explicit evidence and remains reviewable;
- preserve source-specific status and effective dates.

### 17.3 Role semantics

State registry fields are heterogeneous. The adapter must preserve the exact source role and its source wording.

Keep separate:
- `REGISTERED_AGENT` — statutory service-of-process contact; not a director, owner or commercial buyer by implication;
- `INCORPORATOR_OR_ORGANIZER` — formation filing role; not current management by implication;
- `OFFICER` / `DIRECTOR` / `MANAGER` / `MEMBER` — only when explicitly supplied by the source, preserving source-specific meaning and effective dates;
- `LEGAL_REPRESENTATIVE` — only when the jurisdiction's source explicitly supports this legal characterization; do not normalize every officer/agent into this role;
- `COMMERCIAL_DECISION_MAKER` / `OPERATIONAL_DECISION_MAKER` — independently evidenced from the organization's own verified official sources.

A person listed as registered agent, incorporator or organizer must never automatically become a qualified decision-maker.

### 17.4 Fifty-state registry feasibility matrix

Create and maintain a versioned matrix with one row per state (50 rows). For each state, identify and verify from official state sources:

1. Issuing agency and official business-entity search URL.
2. Entity types covered and excluded.
3. Search methods and record retrieval methods.
4. Public fields: entity ID, legal name, entity type, status, formation date, addresses.
5. Person/role fields: registered agent, incorporator/organizer, officers, directors, managers, members, governors or equivalent.
6. Whether filing images/documents are available and whether fees apply.
7. Official bulk/open-data/API availability and exact access route.
8. Authentication, registration, contract or subscription prerequisites.
9. Published pricing, rate limits, concurrency limits and terms.
10. Automated access restrictions, bot controls and prohibited uses.
11. Update cadence, source timestamps and historical coverage.
12. Personal-data exposure and reuse restrictions.
13. Evidence URL, date checked, confidence and unresolved questions.

Use third-party state-by-state inventories only as research indexes. Every material capability, price, term and access claim must be verified against the relevant official agency source before it is marked VERIFIED. Where the official source does not establish a fact, record UNKNOWN.

### 17.5 Progressive coverage and adapter rollout

Do not choose adapter rollout order from convenience or a generic ranking. Produce a documented prioritization proposal using:
- target-customer demand and likely organization distribution;
- official source data completeness for the roles needed;
- lawful automated access and licence terms;
- marginal integration and operating cost;
- freshness and stability;
- ability to obtain organization identity and useful management roles;
- cross-state foreign-qualification complexity.

Phase 3a must define the capability catalogue and contracts so all 50 state jurisdictions can be represented from day one. The first implemented state adapter is selected only after the 50-state feasibility matrix identifies a source with verified, lawful, testable access. Subsequent states are added incrementally behind the same adapter contract.

Do not claim 50-state live coverage because all 50 states have a row in the capability catalogue. Distinguish:
- `NOT_ASSESSED`
- `DOCUMENTATION_VERIFIED`
- `ACCESS_RESTRICTED`
- `CONTRACT_REQUIRED`
- `IMPLEMENTABLE`
- `IMPLEMENTED`
- `LIVE_VERIFIED`
- `NOT_SUPPORTED`

### 17.6 Supplementary US sources

SEC EDGAR is a supplementary disclosure source for reporting entities, not a universal business registry and not a substitute for state formation/qualification records. It may be represented as a separate source family with its own entity identifiers and provenance.

Do not use SEC CIK as a state registry identifier. Cross-source mappings require explicit evidence.

Commercial registry aggregators are not authoritative primary sources for this phase. They may be considered later only through a separately approved source, licensing, accuracy and cost review.

### 17.7 Revised Phase 3a implementation scope

Phase 3a remains deterministic, offline and synthetic-fixture-only. Reorder it as follows:

1. Jurisdiction primitives: US state code, issuing agency/register code, entity type and source capability state.
2. Canonical state registry identity with unambiguous serialization and fixed test vectors.
3. Registry capability catalogue supporting all 50 states and multiple source capability profiles.
4. Normalized organization/registry record with field-level provenance, source-specific role labels and temporal validity.
5. Cross-state foreign-qualification and identity-mapping contracts; collision outcomes remain reviewable.
6. Role contracts separating registered agent, incorporator/organizer, source-defined officers/directors/managers/members, legal representative and commercial/operational decision-maker.
7. Organization JSON-LD extraction from synthetic fixtures as a secondary website-evidence source.
8. Mailbox classification and named-person email evidence gates using synthetic fixtures.
9. Tests for 50-state capability catalogue completeness, unknown/unverified capabilities, cross-state collisions, foreign qualification, role confusion, stale evidence preservation and all prior §16.2 invariants.

Do not implement 50 live adapters in Phase 3a. Do not fetch real registry records or use real personal data.

### 17.8 Revised feasibility workplan

The next source-feasibility work after Phase 3a must cover all 50 states, not only four illustrative states. The audit is documentation-only unless a separate authorization changes that boundary.

The matrix must include all 50 states and be evidence-backed with official URLs. At minimum, identify which states offer:
- official bulk/open data;
- documented API or data subscription;
- individual portal-only lookup;
- paid document retrieval;
- no verified automated access path;
- unclear or contract-dependent access.

Record state-specific exceptions and distinguish data availability from lawful automated reuse. Do not scrape portals or test live endpoints under this authorization.

### 17.9 Explicit unchanged restrictions

No live registry requests, scraping, bulk downloads, account or contract registration, API key creation, personal-data ingestion, registry transport, database/persistence/API, migrations, Candidate changes, provider execution, paid requests, campaigns, sending, staging, merge or deployment are authorized by this market-priority amendment.

The Phase 3a offline implementation authorization remains in force with the US-first scope above. Any live state adapter or real personal-data processing requires separate CTO/Founder approval and legal/access review.

---

## 18. Phase 3R outcome — the §17.8 workplan has been executed (2026-12-05)

§17.8 required the next source-feasibility work to cover all 50 states rather than four
illustrative ones. That work is complete and lives in three documents:

- [AI99_US_STATE_REGISTRY_MATRIX.md](AI99_US_STATE_REGISTRY_MATRIX.md) — the 50-state evidence
  record, with per-state provenance and explicit unknowns.
- [AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md](AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md) — state
  prioritization scorecard, decision-maker strategy, cost and funnel model, B2C reuse matrix,
  implementation sequence and outstanding gates.
- [AI99_US_REGISTRY_ADAPTER_MVP_PROPOSAL.md](AI99_US_REGISTRY_ADAPTER_MVP_PROPOSAL.md) — the first
  adapter proposal, with ten documented contract gaps and a bounded amendment that is **not
  implemented**.

The four headline results, so this report is not read as still-open:

1. Of the categories §17.8 asked to be identified, the answer is: **five states** offer official
   open data (CO, CT, NY, OR, PA); **twenty** state registry portals returned an explicit
   automated-access block to a single plain GET; **forty-five** states have no verified automated
   access path and remain UNKNOWN.
2. **No *inspected* state schema publishes a person email or the organization's website** — six
   schemas inspected (CO, CT, NY, OR, PA, plus California's documented field list). Availability in
   the 44 uninspected states is UNKNOWN. For the actual candidates the registry supplies
   organization identity, industry, geography and officer *names* only, which confirms rather than
   contradicts the two-independent-role-dimension model in §10.3 and §17.3.
3. Recommended first adapter, **conditionally**: **Connecticut**, the only verified state publishing
   a linked officer/director principals register alongside the organization register, with a NAICS
   code. Fallback: **Colorado**, for organization discovery only — it publishes registered agents
   and no officers.
4. **Every candidate fails three eligibility gates, all unresolved.** For all five states,
   `licence.marketingReusePermitted`, `access.automatedAccessPermitted` and
   `access.monetaryCostCentsPerCall` are each UNKNOWN — no source grants commercial reuse, none
   grants automated access as a permission, and none establishes a price or states that access is
   free. No state is `IMPLEMENTABLE`; the binding next steps are legal counsel and registry-operator
   clarification, not engineering.

§17.9's restrictions remain unchanged and were honoured in full during Phase 3R.
