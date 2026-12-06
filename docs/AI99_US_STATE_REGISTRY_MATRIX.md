# AI99 — US 50-State Business Registry Feasibility Matrix

**Phase:** 3R (research and documentation only).
**Status:** evidence record. No runtime, schema or catalogue change accompanies it.
**Matrix version:** `us-state-registry-matrix-2026-12-06-r1`.
**Date researched:** 2026-12-05. Every reachability observation in §3 was taken on that date.
**Revision 1 (2026-12-06):** corrections P1-01 (evidence scope), P1-02 (registry access price is
UNKNOWN, not zero) and P1-03 (robots directives are not automated-access permission) applied. The
underlying observations are unchanged; what changed is how widely they are claimed to generalise.
See [feasibility §14](AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md) for the finding-by-finding summary.
**Baseline:** `356cb024a76bcf72d824c96a030ff6e8b6223313` (accepted `main`; PR #217 merged).
**Companion documents:** [Phase 3R feasibility and prioritization](AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md) ·
[First adapter MVP proposal](AI99_US_REGISTRY_ADAPTER_MVP_PROPOSAL.md) ·
[Phase 2R global feasibility](AI99_PHASE2R_REGISTRY_FEASIBILITY.md) ·
[Phase 3a contract layer](AI99_B2B_PHASE3A_CONTRACT_LAYER.md)

---

## 0. Evidence classes

This document continues the four labels defined in
[Phase 2R §0](AI99_PHASE2R_REGISTRY_FEASIBILITY.md) and adds one, because this phase took
measurements that Phase 2R did not:

- **CODE-CONFIRMED FACT** — read in this repository at the stated file and line.
- **OFFICIAL SOURCE FACT** — read on the state agency's or its open-data portal's own
  documentation or metadata, with the URL given. Direct quotes are in quotation marks.
- **MEASURED OBSERVATION** — the documented result of an HTTP request this phase actually made,
  with date, URL and status code. Environment-dependent: an observation from one network is not
  proof of a permanent property of the host. Stated as an observation, never as a capability.
- **INFERENCE** — a conclusion drawn from the above, not stated by any source.
- **UNKNOWN** — not established. Never silently converted into a negative, a zero or a permission.

A fact with no label is a defect in this document.

---

## 1. Method, and the authorization line that was applied

### 1.1 What was done

1. **Repository inspection** (read-only) of the accepted Phase 3a contracts, to fix the
   vocabularies this matrix must reuse rather than invent.
2. **Catalogue discovery.** The Socrata federated catalogue metadata endpoint
   `https://api.us.socrata.com/api/catalog/v1` was queried with ten keyword searches
   (`business entities`, `corporations registry`, `active corporations`, `business registrations`,
   `secretary of state corporations`, `business master`, `registered agent`, `LLC entity filings`,
   `corporate filings`, `business principals`), restricted to `only=dataset`. Results were filtered
   to `*.gov` domains. This is a **catalogue of dataset descriptions**, not business records.
3. **Official metadata reading.** For each candidate dataset, the owning state portal's own
   metadata endpoint `https://<portal>/api/views/<id>.json` was read. This returns the dataset's
   title, description, declared licence, attribution, agency, update frequency, refresh timestamp
   and the **column schema with per-column descriptions**. It returns no business records.
4. **Access-policy reading.** `robots.txt` was read for each candidate portal host.
5. **Portal reachability sweep.** One single `GET` of the official business-entity search or
   business-services landing page of all 50 states, following redirects, 20–25 s timeout,
   recording status code, response size and `<title>`. One request per state. No search form was
   submitted, no retry was made against any host that refused, and no block was circumvented.
6. **Delegated documentation reading** of agency pages for Connecticut, New York, Colorado,
   California, Texas and Florida.

### 1.2 What was deliberately not done

Per the §11 authorization boundary: no business record was retrieved from any registry; no
`/resource/<id>.json` SODA record endpoint was called; no bulk file was downloaded; no account was
created; no API key or application token was obtained; no contract, subscription or terms
acceptance was performed; no portal search was submitted; no paid request was made; no personal
data was ingested; and no adapter, transport, schema, migration or runtime code was written.

### 1.3 The distinction this phase relied on, stated plainly for review

The authorization permits "reading official public documentation … official API documentation
[and] published data dictionaries", and forbids "live business-record queries" and "registry API
execution".

This phase read **dataset metadata endpoints** (`/api/views/<id>.json`, `robots.txt`, the Socrata
catalogue) and treated **record endpoints** (`/resource/<id>.json`, `/api/views/<id>/rows.csv`,
`/export`) as forbidden. The reasoning: a metadata endpoint is the machine-readable form of the
published data dictionary, returns schema and licence rather than records, and is the only route by
which the field-level and licence facts in §4 could be established at all — the human-readable
`about_data` pages for every Socrata portal are JavaScript-rendered and returned navigation
chrome only (**MEASURED OBSERVATION**, 2026-12-05, four independent hosts).

**This is a judgement call and it is flagged for CTO ruling, not asserted as settled.** Two facts
bound it: no business record was retrieved, and every request this phase made is reproducible from
the URLs recorded in §6. If the CTO judges metadata endpoints to fall outside the boundary, then
the field-level rows in §4 must be downgraded to UNKNOWN; the §3 portal sweep and the catalogue
discovery would be unaffected.

### 1.4 Third-party sources

One extended web search returned only commercial data-vendor pages. Per §3F those were used as
**leads to verify** and are cited nowhere in this matrix as authority. Every capability, field,
licence and freshness claim below traces to a state `.gov` host or to this phase's own recorded
measurement. No vendor inventory was treated as final authority.

---

## 2. Headline result

**Five of fifty states publish their state business-entity register as an official,
machine-readable open dataset discoverable through the federated open-data catalogue:
Colorado, Connecticut, New York, Oregon and Pennsylvania.**

That set is the complete result of the ten-query catalogue sweep in §1.1 step 2
(**MEASURED OBSERVATION**). It is a statement about what that method found, not a proof that no
other state publishes one by another route: a state could publish bulk data on an agency host, a
CKAN portal, an FTP server or an ArcGIS service that this catalogue does not index. Forty-five
states therefore remain **UNKNOWN**, not NOT_SUPPORTED.

**Twenty of fifty state registry portals refused a single plain HTTPS GET of their public search
page** with an explicit block, on one date from one network (§3.2). That is an **observed HTTP
access restriction**, which is a different thing from an established legal restriction and a
different thing again from a permanent property of those hosts. Per §11 no access restriction may
be bypassed, so each observed block is binding on this system **as observed**; whether it would
recur from another network, or reflects any legal prohibition, is **UNKNOWN**.

The one state whose **source capability** supports a first adapter is **Connecticut**, and the
reason is narrow and specific: it is the only state found that publishes the organization register
and a separate **officer/director principals** register as two linked, daily-refreshed, Public
Domain datasets, with an industry classification code on the organization record.

That is a statement about capability only. **No state's access permission, reuse permission or
access price is established by this document**, so Connecticut is a conditional candidate and not
an implementable source (§7, §8).

---

## 3. All 50 states — official portal reachability

### 3.1 How to read this table

The URL column is the official business-entity search or business-services page that was
requested. `Observed` is the single-request result on 2026-12-05 from the development environment.
`Open data` records whether that state's register was found as a machine-readable dataset in §1.1
step 2.

**A `200` is not a capability finding.** It means one page answered. Several of those responses
were JavaScript application shells of a few hundred bytes containing no registry content, which is
noted. **A block is a material finding** under §11: it is the state's own access control, and this
system must honour it.

Proposed `CoverageLifecycleState` values are **documentation only**.
`server/b2b/registry-us-state-catalogue.ts` remains unchanged in this phase (§10), so every one of
the fifty rows is still `NOT_ASSESSED` in code (**CODE-CONFIRMED FACT**,
`server/b2b/registry-us-state-catalogue.ts:62-77`).

### 3.2 The table

| State | Official page requested | Observed 2026-12-05 | Open data found | Proposed lifecycle |
| --- | --- | --- | --- | --- |
| AL | `arc-sos.state.al.us/CGI/CORPNAME.MBR/INPUT` | connect failed after 21 s | no | NOT_ASSESSED |
| AK | `commerce.alaska.gov/web/cbpl/Corporations.aspx` | **403** (`alaska.gov`) | no | NOT_ASSESSED |
| AZ | `ecorp.azcc.gov/` | **403** "Access Blocked \| Arizona Corporation Commission" | no | NOT_ASSESSED |
| AR | `sos.arkansas.gov/business-commercial-services-bcs/` | 200, 70 373 B | no | NOT_ASSESSED |
| CA | `bizfileonline.sos.ca.gov/search/business` | 200, 944 B — JS shell, no content | no | NOT_ASSESSED |
| CO | `coloradosos.gov/biz/` | **403** Cloudflare "Attention Required" | **yes** | DOCUMENTATION_VERIFIED |
| CT | `service.ct.gov/business/s/onlinebusinesssearch` | 200, JS shell ("CSS Error") | **yes** | DOCUMENTATION_VERIFIED |
| DE | `icis.corp.delaware.gov/ecorp/entitysearch/namesearch.aspx` | 200, 46 577 B | no (licences only) | NOT_ASSESSED |
| FL | `search.sunbiz.org/` | **403** Cloudflare "Just a moment…" | no | NOT_ASSESSED |
| GA | `ecorp.sos.ga.gov/BusinessSearch` | **403** Cloudflare | no | NOT_ASSESSED |
| HI | `hbe.ehawaii.gov/documents/search.html` | 200, 595 B — JS shell | no | NOT_ASSESSED |
| ID | `sosbiz.idaho.gov/search/business` | 200, 1 711 B | no | NOT_ASSESSED |
| IL | `apps.ilsos.gov/businessentitysearch/` | **403** "Access Denied" | no | NOT_ASSESSED |
| IN | `bsd.sos.in.gov/publicbusinesssearch` | **403** CloudFront | no | NOT_ASSESSED |
| IA | `sos.iowa.gov/search/business/search.aspx` | **403** Cloudflare | no | NOT_ASSESSED |
| KS | `sos.ks.gov/eforms/BusinessEntity/Search.aspx` | **403** CloudFront | no | NOT_ASSESSED |
| KY | `web.sos.ky.gov/bussearchnprofile/search` | 404 — URL wrong in this sweep | no | NOT_ASSESSED |
| LA | `coraweb.sos.la.gov/CommercialSearch/CommercialSearch.aspx` | 200, 24 604 B | no | NOT_ASSESSED |
| ME | `icrs.informe.org/nei-sos-icrs/ICRS` | TLS name mismatch | no | NOT_ASSESSED |
| MD | `egov.maryland.gov/businessexpress/entitysearch` | 200, 25 127 B | no (licensing report only) | NOT_ASSESSED |
| MA | `corp.sec.state.ma.us/CorpWeb/CorpSearch/CorpSearch.aspx` | redirect loop (>50) | no | NOT_ASSESSED |
| MI | `cofs.lara.state.mi.us/` | TLS handshake failed | no | NOT_ASSESSED |
| MN | `mblsportal.sos.mn.gov/Business/Search` | 200, 48 167 B | no | NOT_ASSESSED |
| MS | `corp.sos.ms.gov/corp/portal/…` | **403** Cloudflare | no | NOT_ASSESSED |
| MO | `bsd.sos.mo.gov/search/business/businesssearch.aspx` | **403** Cloudflare | no | NOT_ASSESSED |
| MT | `biz.sosmt.gov/search/business` | **403** "Montana Business Services - Access Restricted" | no | NOT_ASSESSED |
| NE | `nebraska.gov/sos/corp/corpsearch.cgi` | DNS resolution failed | no | NOT_ASSESSED |
| NV | `esos.nv.gov/EntitySearch/OnlineEntitySearch` | 200, 212 B — JS shell | no | NOT_ASSESSED |
| NH | `quickstart.sos.nh.gov/online/BusinessInquire` | **403** "Website Unavailable" | no | NOT_ASSESSED |
| NJ | `njportal.com/DOR/BusinessNameSearch` | 200, 11 578 B | no | NOT_ASSESSED |
| NM | `enterprise.sos.nm.gov/search` | **403** | no | NOT_ASSESSED |
| NY | `apps.dos.ny.gov/publicInquiry/` | connection reset | **yes** | DOCUMENTATION_VERIFIED |
| NC | `sosnc.gov/online_services/search/…` | **403** Cloudflare | no | NOT_ASSESSED |
| ND | `firststop.sos.nd.gov/search/business` | **403** "Security Check" | no | NOT_ASSESSED |
| OH | `businesssearch.ohiosos.gov/` | **403** maintenance page | no | NOT_ASSESSED |
| OK | `sos.ok.gov/corp/corpInquiryFind.aspx` | 200, 28 380 B | no | NOT_ASSESSED |
| OR | `sos.oregon.gov/business/pages/find.aspx` | 200, 104 238 B | **yes** | DOCUMENTATION_VERIFIED |
| PA | `file.dos.pa.gov/search/business` | **403** "PABusiness Registry Portal - Error Page" | **yes** | DOCUMENTATION_VERIFIED |
| RI | `business.sos.ri.gov/CorpWeb/CorpSearch/CorpSearch.aspx` | 200, 31 031 B | no | NOT_ASSESSED |
| SC | `businessfilings.sc.gov/BusinessFiling/Entity/Search` | connect timeout | no | NOT_ASSESSED |
| SD | `sosenterprise.sd.gov/BusinessServices/…` | 200, 19 724 B | no | NOT_ASSESSED |
| TN | `tncab.tnsos.gov/business-entity-search` | 200, 254 578 B | no | NOT_ASSESSED |
| TX | `sos.texas.gov/corp/businessdata.shtml` | DNS resolution failed (also `sos.state.tx.us`, `comptroller.texas.gov`) | no (franchise taxpayers only) | NOT_ASSESSED |
| UT | `secure.utah.gov/bes/` | **403** Cloudflare | no | NOT_ASSESSED |
| VT | `bizfilings.vermont.gov/online/BusinessInquire` | 200, 29 441 B | no | NOT_ASSESSED |
| VA | `cis.scc.virginia.gov/` | request failed | no | NOT_ASSESSED |
| WA | `ccfs.sos.wa.gov/` | 200, 6 686 B "Corporations and Charities System" | no | NOT_ASSESSED |
| WV | `apps.wv.gov/sos/businessentitysearch/` | 200, 18 982 B | no | NOT_ASSESSED |
| WI | `apps.dfi.wi.gov/apps/corpsearch/Search.aspx` | **403** Cloudflare | no | NOT_ASSESSED |
| WY | `wyobiz.wyo.gov/business/filingsearch.aspx` | 200, 49 414 B | no | NOT_ASSESSED |

### 3.3 Distribution

| Observation | States | Count |
| --- | --- | --- |
| Explicit automated-access block (403 / challenge / "Access Restricted") | AK AZ CO FL GA IL IN IA KS MS MO MT NH NM NC ND OH PA UT WI | **20** |
| Answered 200 with substantive HTML | AR DE ID LA MD MN NJ OK OR RI SD TN VT WA WV WY | 16 |
| Answered 200 with a JavaScript shell and no registry content | CA CT HI NV | 4 |
| Network, DNS or TLS failure from this environment | AL ME MA MI NE NY SC TX VA | 9 |
| Wrong URL used in this sweep | KY | 1 |

Three readings follow, and the difference between them matters.

- **OFFICIAL SOURCE FACT.** Twenty states' registry hosts returned an explicit refusal. Arizona's
  said "Access Blocked", Montana's "Access Restricted", North Dakota's "Security Check". These are
  the operators' own access controls.
- **INFERENCE, bounded to the evidence.** Portal-scraping discovery is not a viable architecture
  **for the twenty states whose blocks were observed**, because §11 forbids bypassing them. Four
  more states served JavaScript-only shells, which is an implementation obstacle rather than a
  refusal. Generalising this into a nationwide conclusion would exceed the evidence: ten states
  produced no usable observation at all. What the evidence does support is narrower and still
  decisive — **a portal-scraping strategy cannot be relied on as the primary US discovery route,
  being unavailable in at least 40 % of states and unverified in a further 20 %.** That is
  consistent with the accepted registry-first design and is offered as corroboration of it, not as
  proof that no portal route could ever work.
- **UNKNOWN, and not to be read as a block.** The nine network failures are properties of this
  development environment, not of the states. Texas in particular failed DNS resolution for three
  separate official hosts from two different clients, so **nothing about Texas is established by
  this phase** — neither its capabilities nor its restrictions. Kentucky's 404 is this document's
  own error. These ten states need a re-check from a different network before any claim is made.

### 3.4 California, Texas and Florida — the large markets, honestly

These three were researched specifically because of their economic size. The result is thin and
must not be dressed up.

**California.** **OFFICIAL SOURCE FACT**
(`https://www.sos.ca.gov/business-programs/business-entities/information-requests`, read
2026-12-05): the Secretary of State offers "Free online access to over 17 million corporate,
limited liability company and limited partnership images … at bizfileOnline.sos.ca.gov", and the
online search covers "Officer, director, member, manager names and addresses". The same page
states that "Personal information such as telephone numbers, email addresses and social security
numbers of business entity members … is not made of record". No REST API, SOAP API, bulk download,
FTP service or data subscription is documented on any page read. The bizfile search application
returned a 944-byte JavaScript shell. **Officer and director names exist in California and are the
richest role data of any state examined — and no documented machine-readable route to them was
found.** Access terms, pricing and update frequency: **UNKNOWN**.

**Texas.** **UNKNOWN.** `www.sos.state.tx.us`, `www.sos.texas.gov` and `comptroller.texas.gov` all
failed DNS resolution from this environment, from both the delegated reader and a direct client.
No Texas fact is established. The only Texas dataset the catalogue sweep surfaced is the
Comptroller's "Active Franchise Taxpayers" on `data.texas.gov`, which is a tax-status list and not
the Secretary of State's formation register; it was not assessed.

**Florida.** **UNKNOWN.** `dos.fl.gov` and `search.sunbiz.org` returned HTTP 403 to every request,
including the documentation page for Sunbiz data downloads. The block was not circumvented. The
existence of a Florida bulk-data product is therefore **UNKNOWN to this phase** — it was neither
confirmed nor ruled out.

**Required next step for all three:** re-attempt from a different network path, and for California
and Florida obtain the terms pages through a route that honours the operators' controls. Until then
no adapter may be proposed for any of them.

---

## 4. The five states with a verified machine-readable register

Each subsection follows the §3 schedule: **A** registry identity and coverage, **B** discovery
capabilities (kept strictly separate from verification capabilities), **C** machine-readable
access, **D** data fields, **E** legal and commercial conditions, **F** provenance.

Everything in §4 traces to the owning state portal's own metadata endpoint, read 2026-12-05.

### 4.0 What all five share

**OFFICIAL SOURCE FACT.** All five registers are published on Socrata-platform portals on state
`.gov` hosts. All five hosts serve a `robots.txt` whose rule body is byte-identical (verified by
diff after removing each file's own `Sitemap:` line) and which states:

```
User-agent: *
Crawl-delay: 1
```

The 64-line rule body disallows the portals' faceted browse UI query strings
(`/browse`, `/catalog`, `/facet`, `/page` with `&q=`, `&category=`, `&sortBy=` …), plus
`/OData.svc/`, `/api/odata/`, `/api/collocate*`, `/browse/embed`, `/login`, `/reset_password/`,
`/tiles/`, `*/edit` and `*/alt`.

Two consequences, both load-bearing for the MVP proposal:

- **OFFICIAL SOURCE FACT.** Neither `/resource/` (the SODA record endpoint) nor `/api/views/` is
  disallowed for any user-agent. The OData interface **is** disallowed, so an adapter must use SODA
  and must not use OData.
- **OFFICIAL SOURCE FACT.** `Crawl-delay: 1` is the one documented pacing figure that exists for
  these hosts. **INFERENCE:** it is the per-host pacing budget an adapter must honour, which caps
  a single host at ~1 request/second and makes per-host pacing (already required by
  `AGENTS.md` §4.3) the binding throughput constraint rather than any published API quota.

**OFFICIAL SOURCE FACT — SODA platform conditions** (`dev.socrata.com`, read 2026-12-05):

| Condition | Documented statement |
| --- | --- |
| Application token | Optional for SODA 2.x: "it is possible to perform simple unauthenticated queries", but "you'll be subjected to a much lower throttling limit for all requests originating from your IP address". For SODA 3.0: "Query requests must be either authenticated by a user or marked with a valid application token." |
| Numeric rate limit | **UNKNOWN.** No requests-per-hour or per-day figure is published. "IP addresses that make too many requests during a given period may be subject to throttling"; with a token, "we do not throttle API requests that are using an application token … unless those requests are determined to be abusive or malicious"; "We reserve the right to change these throttling limits with notice." |
| Throttle signal | HTTP `429`. |
| Max rows per request / max offset | **UNKNOWN.** Not published. `{ pageNumber: 1, pageSize: 1000 }` appears as an example, not a limit. |
| Paging | A `page` object on `/query`; "we also impose an ordering upon the results to make sure you're paging through a consistent set of rows", but "as the page number rises, query performance will decrease drastically" and "It is advised that you try to use filters to find the information you want". `/export` "focuses on providing the entire dataset". |
| Documented filters | `like` ("substring searches in text strings"), `not like`, `starts_with`, `between … and`, `not between`, `in(...)`, and date-part functions (`date_extract_y`, `date_trunc_ymd`). Exact-equality and `>` / `<` operators: not stated on the pages read (deferred to datatype docs, not fetched) — **UNKNOWN**. |
| Token registration cost | "You can obtain an application token by registering for one in your Socrata profile." No contract, payment or organizational identity requirement is stated. Obtaining one is **not authorized** in this phase. |
| Commercial-use / redistribution terms for the data | **Not addressed by the platform documentation.** Data terms come from each dataset's own licence and its portal's terms. The documentation site's own CC BY-NC-SA notice applies to the documentation, not to any dataset, and must not be read across. |

**Three critical UNKNOWNs common to all five.**

1. **No numeric request quota is published.** An adapter cannot pin `maxRequestsPerWindow`,
   `windowSeconds`, `maxConcurrentRequests` or `maxResponsesPerDay` in `RegistryAccessPolicy` from
   documentation (**CODE-CONFIRMED FACT**, `server/b2b/registry-capability.ts`). Those slots must
   stay `null`, and the adapter must derive its own bound from `Crawl-delay: 1` — a **self-imposed**
   bound, explicitly not an operator-granted allowance.
2. **No price is published, and no source states that access is free.** `monetaryCostCentsPerCall`
   must stay `null` / UNKNOWN. Absence of a documented fee is not a documented zero.
3. **No source grants automated access as a permission.** `robots.txt` is an access *policy* that
   tells a crawler which paths it may request; it is not a licence, and it is emphatically not
   commercial reuse permission. `automatedAccessPermitted` stays `UNKNOWN` for all five states, and
   no amount of robots-level permissiveness may be read as satisfying a licensing or legal gate.

---

### 4.1 Connecticut — the only state with a linked officer/director register

#### A. Registry identity and coverage

| Item | Value | Class |
| --- | --- | --- |
| Jurisdiction | Connecticut (US-CT) | — |
| Issuing agency | "Office of the Secretary of the State", Business Services Division | OFFICIAL SOURCE FACT (`data.ct.gov/api/views/n7gp-d28j.json`, `metadata.custom_fields.Agency.Agency`) |
| Dataset attribution | "Secretary of the State" (master), "Connecticut Secretary of the State" (principals, agents) | OFFICIAL SOURCE FACT |
| Official register | "Connecticut Business Registry" — published as a master table plus four linked subsidiary tables | OFFICIAL SOURCE FACT |
| Public search system | "Business Records Search tool" at `service.ct.gov` | OFFICIAL SOURCE FACT (`business.ct.gov`) — returned a JS shell, MEASURED OBSERVATION |
| Organization identifier | `accountnumber` — "Business ID number (Authoritative Legal Entity Identifier) Unique". A second `id` is "System generated unique identifier. This is the unique key to associate the subsidiary data sets." | OFFICIAL SOURCE FACT (column descriptions) |
| Identifier format | **UNKNOWN.** Both are typed `text`; no pattern, length or check-digit rule is documented. | UNKNOWN |
| Domestic vs foreign semantics | Documented on the field itself: `date_registration` — "For domestic businesses, this is the date the business was formed. For foreign businesses, this is the date they registered in Connecticut." `dissolution_date` — "If the entity is dissolved, the date it dissolved. This is also the withdrawal date if a foreign registered entity." | OFFICIAL SOURCE FACT |
| Formation jurisdiction | `state_or_territory_formation`, `country_formation`, `formation_place` | OFFICIAL SOURCE FACT |
| Entity status | `status` ("Business Status") and `sub_status` ("Business sub-status") | OFFICIAL SOURCE FACT |
| Status code vocabulary | **UNKNOWN.** No enumeration of permitted `status`, `sub_status`, `business_type` or `designation` values is published, and enumerating them from records is not authorized in this phase. | UNKNOWN |
| Entity types covered / excluded | **UNKNOWN.** `business_type` exists; its domain is not documented. The register is described as the master business table for the registry, with no stated exclusions. **Revision 2 raises the consequence of this UNKNOWN:** because it is not established that the register covers only entities with legal personality separate from a natural person, it is **not established that organization discovery avoids personal data**. This is **PD-GATE-01** and it now blocks the organization-only pilot phase, not merely the status filter ([feasibility §12.10.5](AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md)) | UNKNOWN |

This is the **strongest documented identity semantics of the five states**, and the only one where
domestic-formation versus foreign-qualification is defined on the field rather than left to be
guessed — which is exactly the distinction
[Phase 2R §17.2](AI99_PHASE2R_REGISTRY_FEASIBILITY.md) requires an adapter to preserve.

#### B. Discovery capabilities (distinct from verification)

| Capability | Status | Basis |
| --- | --- | --- |
| Exact identifier lookup | SUPPORTED | `accountnumber` / `id` columns; SODA filtering |
| Full name search | SUPPORTED | `name` ("Business Name") |
| Partial / substring name search | SUPPORTED | `like`, `starts_with` are documented SoQL functions |
| **Industry / activity filtering** | **SUPPORTED** | `naics_code` ("NAICS Code"), `naics_sub_code` ("NAICS Subcode") |
| **Geographic filtering** | **SUPPORTED** | `billingcity` ("Business City"), `billingstate`, `billingpostalcode`; plus records-address and mailing-address city/state/zip; `geo_location` typed `point` |
| **Formation-date filtering** | **SUPPORTED** | `date_registration` typed `calendar_date`; `between … and` documented |
| **Active-status filtering** | **SUPPORTED** | `status`, `sub_status` — though their value vocabulary is UNKNOWN, so the filter cannot be *written* until the vocabulary is established |
| Bulk discovery | TECHNICALLY AVAILABLE, **not to be used** | `/export` is documented. Using it would be a full-register download, which this phase is not authorized to perform and which the accepted adapter contract deliberately refuses |
| Enumeration (criteria-free) | **REFUSED BY OUR OWN CONTRACT** | **CODE-CONFIRMED FACT**: `normalizeSearchCriteria` throws "A search must name an identifier or an organization name" — "A criteria-free search would be an enumeration request" (`server/b2b/registry-adapter.ts`) |
| Incremental update detection | **NOT SUPPORTED by documented fields** | `create_dt` is documented as "Date this data set was last refreshed" — a **dataset-level** refresh stamp, not a per-record change timestamp. No `:updated_at` system column appears in the schema. A per-record change feed is **UNKNOWN** |
| Representative-name search | SUPPORTED at source, **constrained by contract** | The principals dataset is independently filterable by `lastname`/`firstname`. **CODE-CONFIRMED FACT**: `RepresentativeSearchCriteria.organizationScope` is mandatory, so the adapter cannot enumerate people (`server/b2b/registry-adapter.ts`) |

The combination **NAICS + geography + status + formation date** is what makes Connecticut a
*discovery* source and not merely a *verification* source. It is the only one of the five states
that carries an industry classification code.

#### C. Machine-readable access

| Item | Value | Class |
| --- | --- | --- |
| Channel | Socrata SODA REST over published open datasets | OFFICIAL SOURCE FACT |
| `RegistryAccessChannel` mapping | **Ambiguous — see gap G-8 in the MVP proposal.** SODA is a REST query interface onto a bulk open dataset, so both `OPEN_DATA_BULK` and `REGISTRY_REST` arguably fit | CODE-CONFIRMED FACT (`server/b2b/registry-field.ts:43-51`) + INFERENCE |
| Datasets | `n7gp-d28j` Business Master (63 columns); `ka36-64k6` Principals (26); `qh2m-n44y` Agents (36); `ah3s-bes7` Filing History; `enwv-52we` Name Change History | OFFICIAL SOURCE FACT |
| Join key | `business_id` on principals — "the unique key to associate the principal data to the data found on the Connecticut Business Registry - Business Master data set"; `business_key` on agents | OFFICIAL SOURCE FACT |
| Update frequency | "Daily" on master, principals and agents | OFFICIAL SOURCE FACT (`Details.Update Frequency`) |
| Observed last refresh | Master 2026-12-05T12:52:19Z; Principals 2026-12-05T10:40:00Z; Agents 2026-12-05T09:15:27Z | MEASURED OBSERVATION |
| Authentication | None for reading; app token optional/recommended (see §4.0). **Conflict recorded in revision 2:** the current `dev.socrata.com` documentation is SODA3-only and states that queries to `/api/v3/views/{id}/query.json` "must be either authenticated by a user or marked with a valid application token". Whether unauthenticated reads remain available on these datasets, and whether **server-side field selection** specifically requires a credential, is **UNKNOWN** | OFFICIAL SOURCE FACT + **UNKNOWN** |
| Server-side field projection | **UNKNOWN for these datasets.** A `SELECT` clause is documented in general — "operates much as it does in SQL", retrieving "only" named fields — but the SODA 2.1 `$select` query-string form is **no longer documented** on the pages read, and no CT dataset was queried (§11). This is **PD-GATE-02** in [feasibility §12.10.5](AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md): without verified source-side projection, only parser-side removal is available, which cannot support a no-personal-data claim | MEASURED OBSERVATION (docs, 2026-12-06) + UNKNOWN |
| Contract or subscription | None documented on the pages read | OFFICIAL SOURCE FACT (absence) |
| Monetary cost | **UNKNOWN.** No price is published, and **no official source states that access is free.** An absence of a documented fee is not a documented zero price, and must not be recorded as one | UNKNOWN |
| Rate / concurrency limit | **UNKNOWN** — none published (§4.0) | UNKNOWN |
| Separate paid bulk product | **UNKNOWN.** None found on `business.ct.gov` or `data.ct.gov`; the Secretary of the State's own business-services page returned 404 at the URL tried | UNKNOWN |

#### D. Data fields

Mapped onto the 18 accepted `REGISTRY_FIELD_KEYS`
(**CODE-CONFIRMED FACT**, `server/b2b/registry-capability.ts`) so the matrix reuses the accepted
vocabulary instead of inventing one, with a US-specific addendum below.

| `RegistryFieldKey` | CT status | Source column(s) |
| --- | --- | --- |
| `organizationName` | SUPPORTED | `name` |
| `alternativeNames` | CONDITIONAL | `business_name_in_state_country`; separate Name Change History dataset `enwv-52we` |
| `legalForm` | SUPPORTED | `business_type` (vocabulary UNKNOWN) |
| `entityStatus` | SUPPORTED | `status`, `sub_status`, `dissolution_date`, `reason_for_administrative` |
| `registeredAddress` | SUPPORTED | `billingstreet`/`city`/`state`/`postalcode`/`country`; records address; office jurisdiction |
| `activityClassification` | **SUPPORTED** | `naics_code`, `naics_sub_code` |
| `incorporationDate` | SUPPORTED | `date_registration` (domestic = formation, foreign = CT registration); `began_transacting_in_ct`; `date_of_organization_meeting` |
| `vatIdentifier` | **NOT_SUPPORTED** | The United States has no VAT. Applies to all 50 states |
| `organizationEmail` | SUPPORTED **but unusable** | `business_email_address` — see §4.1 E |
| `organizationPhone` | NOT_SUPPORTED | No phone column in the 63-column schema |
| `declaredWebsite` | **NOT_SUPPORTED** | No website or URL column in the schema. Website discovery must come from outside the registry |
| `registeredPersons` | **SUPPORTED** | Principals dataset `ka36-64k6`, joined on `business_id` |
| `representationRights` | **NOT_SUPPORTED** | No representation-rights, signing-authority or joint-representation field exists |
| `representativeEffectiveDates` | **NOT_SUPPORTED** | Principals has no appointment or termination date. `create_dt` is a dataset refresh stamp |
| `representativeNationalIdentityCode` | NOT_SUPPORTED | Absent, and not sought |
| `representativeDateOfBirth` | NOT_SUPPORTED | Absent, and not sought |
| `representativePersonEmail` | **NOT_SUPPORTED** | Principals has no email column. The Agents dataset has `email`, which is an agent mailbox and is excluded by §6 |
| `crossCompanyPersonIdentifier` | NOT_SUPPORTED | No stable person identifier; only name strings |

US-specific addendum, no accepted field key yet:

| Item | CT status | Notes |
| --- | --- | --- |
| Officer / director designation | **SUPPORTED, coarse** | `designation` — "Whether designated an officer or director". **This is the single most important limitation in this document: Connecticut distinguishes officer from director and nothing more.** No title (CEO, President, Managing Member) is published |
| Principal type | SUPPORTED | `type` — "Principal type is business or individual". A principal may be an organization, so a person must not be assumed |
| Principal name parts | SUPPORTED | `firstname`, `middlename`, `lastname`, `suffix`, plus concatenated `name__c` |
| Principal residence address | SUPPORTED | Residence street/city/state/zip/country — personal data; see E |
| Registered agent | SUPPORTED, **separately** | Agents dataset, incl. `agent_phone` and `email`. Never a decision-maker (§6) |
| Formation jurisdiction | SUPPORTED | `state_or_territory_formation`, `country_formation`, `formation_place`, `citizenship` |
| Authorized shares | SUPPORTED | `total_authorized_shares` |
| Diversity self-certifications | SUPPORTED | `woman_owned_organization`, `veteran_owned_organization`, `minority_owned_organization`, `organization_is_lgbtqi_owned`, `org_owned_by_person_s_with` — all `checkbox`. **Protected-characteristic data. Must not be used for targeting or segmentation; out of scope and listed only for completeness** |
| Annual report due date | SUPPORTED | `annual_report_due_date` |

#### E. Legal and commercial access conditions

| Item | Finding | Class |
| --- | --- | --- |
| Declared licence — Business Master | **"Public Domain"** | OFFICIAL SOURCE FACT (`license.name` in `/api/views/n7gp-d28j.json`) |
| Declared licence — Principals | **"Public Domain"** | OFFICIAL SOURCE FACT (`/api/views/ka36-64k6.json`) |
| Declared licence — Agents | **none declared** (`license` is null) | OFFICIAL SOURCE FACT. The agents dataset is therefore on weaker footing than the two the MVP needs. It is not needed |
| Licence URL / text | **UNKNOWN.** `termsLink` is null; "Public Domain" is a bare label with no linked instrument | UNKNOWN |
| Attribution required | **UNKNOWN.** No attribution requirement is stated. `attribution` carries "Secretary of the State" as provenance metadata, which is not the same as an obligation | UNKNOWN |
| Automated access permitted | **UNKNOWN as a permission; constrained as a policy.** `data.ct.gov/terms` is silent on automated access, scraping and rate limits. `robots.txt` permits the record and metadata paths with `Crawl-delay: 1`. A robots policy is an access policy, **not** a grant of commercial reuse rights | OFFICIAL SOURCE FACT + INFERENCE |
| Commercial reuse permitted | **UNKNOWN.** Not addressed by `data.ct.gov/terms`. "Public Domain" on the dataset is suggestive but is not an explicit commercial-reuse grant, and this document will not upgrade it into one | UNKNOWN |
| Redistribution | **UNKNOWN.** Not addressed | UNKNOWN |
| Bulk use restricted | **UNKNOWN** | UNKNOWN |
| Marketing reuse permitted | **UNKNOWN — and this is the decisive open item.** No source read states that these records may be used to contact the people in them | UNKNOWN |
| Warranty | Disclaimed: data is "provided as a public service on an 'as is' basis" and "the State shall make no warranty, representation or guaranty of any type as to the content, accuracy" | OFFICIAL SOURCE FACT (`data.ct.gov/terms`) |
| Liability | The State "shall assume no liability for: any errors, omissions or inaccuracies in the publishable data" | OFFICIAL SOURCE FACT |
| Continuity | The State reserves "the right to discontinue availability of content on the Connecticut Open Data Portal at any time and for any reason" | OFFICIAL SOURCE FACT |
| Personal-data statement | **UNKNOWN.** No statement was found governing reuse of principal names or residence addresses. `portal.ct.gov/datapolicy` is a Data and Policy Analytics landing page with no reuse terms | UNKNOWN |
| Personal data actually present — Principals | **Yes, and it is the sensitive part.** Principal **residence** street, city, state, zip and country, alongside names | OFFICIAL SOURCE FACT |
| Personal data actually present — **Business Master** | **Yes — corrected in revision 2.** Earlier revisions treated the organization record as personal-data-free. It is not: `name` is a natural person's name wherever the register covers sole proprietorships or trade names (entity types **UNKNOWN**, §4.1 A); `billingstreet` and the records address can be a **residence** for home-based entities; `business_email_address` can be a named individual's mailbox at a one-person entity; **the five diversity self-certification columns and `citizenship` sit on this record** and can reveal Art. 9(1) categories about an identifiable owner. See [feasibility §12.10](AI99_PHASE3R_US_REGISTRY_FEASIBILITY.md) M-1 … M-5 | OFFICIAL SOURCE FACT (columns) + INFERENCE (consequence) |

**This is the gate that matters.** Connecticut is technically the best source found and its legal
position is *not* established. "Public Domain" on a dataset tells us about copyright in the
compilation. It says nothing about whether personal data drawn from it may lawfully be used to send
commercial outreach, which is governed by other law entirely. Per the directive, marketing reuse
stays **UNKNOWN**, and per `AGENTS.md` §4.5 discovering an email never permits outreach regardless.

#### F. Provenance

| Source | URL | Read |
| --- | --- | --- |
| Business Master metadata | `https://data.ct.gov/api/views/n7gp-d28j.json` | 2026-12-05 |
| Principals metadata | `https://data.ct.gov/api/views/ka36-64k6.json` | 2026-12-05 |
| Agents metadata | `https://data.ct.gov/api/views/qh2m-n44y.json` | 2026-12-05 |
| Portal access policy | `https://data.ct.gov/robots.txt` | 2026-12-05 |
| Portal terms | `https://data.ct.gov/terms` | 2026-12-05 |
| Business services | `https://business.ct.gov/` | 2026-12-05 |
| Data policy landing | `https://portal.ct.gov/datapolicy?language=en_US` | 2026-12-05 |
| Search application | `https://service.ct.gov/business/s/onlinebusinesssearch` | 2026-12-05 — JS shell, unreadable |
| SOS business services | `https://portal.ct.gov/sots/business-services/business-services-home` | 2026-12-05 — **404** |

**Remaining uncertainty for Connecticut:** marketing and commercial reuse permission; the licence
instrument behind the "Public Domain" label; `status` / `sub_status` / `business_type` /
`designation` value vocabularies; identifier format; entity types excluded; any numeric rate limit;
whether a per-record change timestamp is obtainable; total row count.

---

### 4.2 Colorado — the largest verified register, with no officers

#### A / C — identity and access

| Item | Value | Class |
| --- | --- | --- |
| Issuing agency | "CDOS - Colorado Department of State" | OFFICIAL SOURCE FACT (`data.colorado.gov/api/views/4ykn-tg5h.json`) |
| Dataset | "Business Entities in Colorado" `4ykn-tg5h`, 35 columns | OFFICIAL SOURCE FACT |
| Coverage | "Colorado Business Entities (corporations, LLCs, etc.) registered with the Colorado Department of State (CDOS) **since 1864**" | OFFICIAL SOURCE FACT |
| Scale | "Total-Records-At-Initial-Publish": **1 327 227**; the long description adds "As of March 2018 there are over 1.7 million unique business id's registered with the state of co, and there is a (very rough) average of 2,000 new businesses added each week" | OFFICIAL SOURCE FACT |
| Identifier | `entityid` — "Entity and Entity Id are the business number from CDOS (also the unique identifier)" | OFFICIAL SOURCE FACT |
| Update frequency | "daily", "Every day after midnight", update type "Automated" | OFFICIAL SOURCE FACT |
| Observed last refresh | 2026-12-05T12:38:45Z | MEASURED OBSERVATION |
| Declared licence | **"Public Domain"**; attribution metadata "CDOS" | OFFICIAL SOURCE FACT |
| Agency data series page | `https://www.sos.state.co.us/biz/BusinessEntityCriteriaExt.do` | OFFICIAL SOURCE FACT (dataset metadata) |
| Further documentation | `https://www.sos.state.co.us/pubs/info_center/eLearningCourses/BIC-BusinessFilingData/index.html` | OFFICIAL SOURCE FACT (dataset metadata), **not read** — the SOS host blocks automated clients |
| Portal terms | Requires a disclaimer on applications displaying the data, opening "The data made available here has been modified for use from its original source, which is the State of Colorado"; reserves the right "to require the termination of any and all displaying, distributing or otherwise using any or all of the data"; disclaims warranty in capitals | OFFICIAL SOURCE FACT (`data.colorado.gov/terms`) |

#### B / D — discovery and fields

**Columns (35):** `entityid`, `entityname`, `entitystatus`, `entitytype`, `entityformdate`,
`jurisdictonofformation` *(sic)*, principal address 1/2 + city/state/zip/country, mailing address
1/2 + city/state/zip/country, `agentfirstname`, `agentmiddlename`, `agentlastname`, `agentsuffix`,
`agentorganizationname`, and agent principal + mailing address blocks.

| Capability | Status | Basis |
| --- | --- | --- |
| Exact identifier lookup | SUPPORTED | `entityid` |
| Name / partial name search | SUPPORTED | `entityname` + documented `like` / `starts_with` |
| Active-status filtering | SUPPORTED | `entitystatus` (vocabulary UNKNOWN) |
| Geographic filtering | SUPPORTED **with a documented caveat** | `principalcity`/`state`/`zip`. The metadata warns: "Principal Address, however, is not always guaranteed to be the physical location of the business entity's main operation. Some businesses can be registered in CO but have an address outside of the state or may list a PO box" |
| Formation-date filtering | SUPPORTED | `entityformdate` |
| Formation jurisdiction | SUPPORTED | `jurisdictonofformation` |
| **Industry filtering** | **NOT_SUPPORTED** | No NAICS, SIC or activity column |
| `declaredWebsite`, `organizationEmail`, `organizationPhone` | **NOT_SUPPORTED** | Absent |
| **Officers / directors / managers / members** | **NOT_SUPPORTED** | **The only persons in the dataset are registered agents.** Per `AGENTS.md` and §6, a registered agent must never automatically qualify as a decision-maker |
| Incremental updates | **UNKNOWN** | No per-record change timestamp documented |
| Companion datasets | Trade Names `u7sb-g482`, Transaction History `casm-dbbj`, Trademarks `d3m2-b6we`, UCC filings | OFFICIAL SOURCE FACT |

**The Colorado verdict in one line:** the biggest and freshest organization-discovery source found
— at an **UNKNOWN** access price, like every other state here — and it contributes **nothing** to
decision-maker discovery. A Colorado adapter would hand every person-finding job to the
organization's own website.

**Remaining uncertainty:** commercial and marketing reuse (terms are silent; the required
disclaimer and the reserved right to compel termination of use are *constraints*, not a grant);
`entitystatus` / `entitytype` vocabularies; whether the eLearning documentation adds field
definitions (host blocks automated access, so **UNKNOWN**).

---

### 4.3 New York, Oregon, Pennsylvania — verified, weaker

#### New York

**OFFICIAL SOURCE FACT** (`data.ny.gov/api/views/*.json`, read 2026-12-05).
Agency "New York State Department of State", "Division of Corporations". A departmental contact
alias is published in the dataset metadata; it is deliberately not reproduced here, being exactly
the class of role mailbox the accepted policy never promotes.

| Item | Finding |
| --- | --- |
| Primary dataset | "Active Corporations: Beginning 1800" `n9v6-gdp6`, 30 columns. "This dataset contains information on all active corporations as of the last business day of the specified month and year." Notes: "This data does not include information on inactive corporations." |
| Freshness | **"Posting Frequency: Monthly"** — the weakest of the five. Observed refresh 2026-12-04T14:10:27Z |
| Companion datasets | "Corporations and Other Entities: All Filings" `63wc-4exh` (37 cols, **weekly**) plus Address, Stock, Constituent, Entity Status History, Name Status History, Limited Partnerships sub-tables; "Daily Corporation and Other Entity Filing Data" `k4vb-judh` (67 cols, **daily**, "processed in the previous thirty days") |
| Discovery fields | `current_entity_name`, `entity_type`, `county`, `jurisdiction`, `initial_dos_filing_date`, `location_city`/`state`/`zip`. Portal metadata declares `county` and `location_city` as filterable local-data columns |
| Industry filtering | **NOT_SUPPORTED** — no NAICS or activity column |
| Status filtering | **NOT_SUPPORTED as a field** — the dataset is pre-filtered to active, so "active" is a property of the dataset, not a queryable column. Status history exists separately (`3gg2-jgnp`) |
| Person fields | `chairman_name` + address; `registered_agent_name` + address; `dos_process_name` + address. **A chairman is a genuine officer**, but it is one role, and how often it is populated is **UNKNOWN**. Registered agent and process agent are excluded by §6 |
| `declaredWebsite` / emails | NOT_SUPPORTED |
| Declared licence | **none** — the `license` field is null on `n9v6-gdp6`, `63wc-4exh` and `k4vb-judh` |
| Documented limitations | "Current Entity Name: Contains only the name by which the corporation is currently known. The corporation may have been known under other names in the past. County: Contains the current county of incorporation. Counties of incorporation are subject to change at the whim of the corporation." And: the Department "make[s] no representation, warranty or guarantee as to the accuracy, completeness, currency or suitability of the data for any purpose" |
| Terms | **UNKNOWN.** A terms page exists at `https://data.ny.gov/dataset/OPEN-NY-Terms-Of-Use/77gx-ii52`; its body did not render to the automated reader |
| Separate bulk product | **UNKNOWN.** The DOS division page describes plain and certified copies and certificates of status, with no bulk product or price |

**INFERENCE.** New York's monthly cadence on the only pre-filtered-active dataset, absent licence
declaration and single-officer coverage make it a verification source rather than a discovery
source, despite being the largest market of the five.

#### Oregon

**OFFICIAL SOURCE FACT** (`data.oregon.gov/api/views/*.json`, read 2026-12-05).
Agency "Oregon Secretary of State", "Secretary of State - Corporation Division";
agency URL `https://sos.oregon.gov/business/Pages/default.aspx`.

| Item | Finding |
| --- | --- |
| Primary dataset | "Active Businesses - ALL" `tckn-sxa6`, 19 columns: "All Active businesses - Principal Place of Business address, Mailing address, Registered Agent, Authorized Representative." Publishing and change frequency "Weekly"; observed refresh 2026-12-01T15:50:54Z |
| Companion datasets | "New Businesses Registered Last Month" `esjy-u4fc` (monthly) plus twelve per-month lists; "Active Nonprofit Corporations" `8kyv-b2kw`; "Active Benefit Companies" `baig-8b9x`; "Active Businesses - County Data" `6g49-bcrm` |
| Identifier | `registry_number` |
| Discovery fields | `business_name`, `entity_type`, `registry_date`, `city`, `state`, `zip`, `jurisdiction` |
| Industry filtering | **NOT_SUPPORTED** |
| Status filtering | **NOT_SUPPORTED as a field** — pre-filtered to active |
| Person fields | `associated_name_type` + `first_name` / `middle_name` / `last_name` / `suffix`, with `not_of_record_entity`, `entity_of_record_reg_number`, `entity_of_record_name`. The description names "Registered Agent, Authorized Representative" as the kinds present. **The `associated_name_type` value vocabulary is UNKNOWN** — "Data Dictionary: No" is declared on the dataset — so which values denote an officer rather than an agent cannot be established from documentation |
| Notable | `business_details` is typed `url` — a per-record link back to the official registry page. A legitimate, officially published organization-level citation target |
| Declared licence | **Split.** `esjy-u4fc` declares "Public Domain U.S. Government" with `https://www.usa.gov/government-works` and attribution "Corporation Division". `tckn-sxa6` — the one an adapter would use — declares **no licence and no attribution** |

**INFERENCE.** Oregon's `associated_name_type` is the most interesting unresolved lead in this
matrix: if its vocabulary distinguishes officers from agents, Oregon becomes a second
decision-maker-capable state. Establishing that needs the Corporation Division's own field
documentation, which was not located. Until then it is **UNKNOWN**, and under §6 an undocumented
role label may not be interpreted as an officer.

#### Pennsylvania

**OFFICIAL SOURCE FACT** (`data.pa.gov/api/views/xvd7-5r2c.json`, read 2026-12-05).
Agency "Department of State (DOS)".

| Item | Finding |
| --- | --- |
| Dataset | "Registered Businesses in PA Current by County Department of State" `xvd7-5r2c`, 22 columns. "This dataset contains **counts** of active business registrations in Pennsylvania and is broken down by County." It directs readers to a separate "Filtered View - Distinct Registered Businesses in PA" at `3urc-uaba` for "a Distinct count and view of each business" |
| Freshness | "Update Frequency: Monthly"; observed refresh 2026-12-03T17:52:45Z |
| Identifier | `filing_number` |
| Discovery fields | `business_name`, `typeofbusinessregistration`, `creationdate`, `city`, `state`, `zip`, `shortcountyname`, `county_code`, plus a `point` geocode |
| Industry filtering | **NOT_SUPPORTED** |
| Status filtering | **NOT_SUPPORTED as a field** — described as active registrations |
| Person fields | `party_type` + `first_name` / `middle_name` / `last_name`. **`party_type` vocabulary is UNKNOWN** |
| Declared licence | "Public Domain U.S. Government", `https://www.usa.gov/government-works`; attribution "Department of State" — **the clearest licence declaration of the five** |
| Caveat | The primary published dataset is a **counts** dataset; the per-business data lives in a derived filtered view. An adapter would depend on that derived view, which is a weaker contract than a primary dataset |
| Portal access | `file.dos.pa.gov` returned **403** to the portal sweep, so the registry application itself is closed to automated access even though the open dataset is not |

---

## 5. Cross-state comparison

### 5.1 Capability summary

| | CT | CO | NY | OR | PA |
| --- | --- | --- | --- | --- | --- |
| Official open dataset | yes | yes | yes | yes | yes (derived view) |
| Declared licence | Public Domain | Public Domain | **none** | **none** on the usable dataset | Public Domain U.S. Gov. |
| Documented freshness | **daily** | **daily** | monthly | weekly | monthly |
| Exact identifier lookup | ✓ | ✓ | ✓ | ✓ | ✓ |
| Name / partial name | ✓ | ✓ | ✓ | ✓ | ✓ |
| **Industry (NAICS)** | **✓** | ✗ | ✗ | ✗ | ✗ |
| Geographic | ✓ | ✓ (caveat) | ✓ | ✓ | ✓ |
| Formation date | ✓ | ✓ | ✓ | ✓ | ✓ |
| Status as a field | ✓ | ✓ | ✗ (pre-filtered) | ✗ (pre-filtered) | ✗ (pre-filtered) |
| Domestic vs foreign documented | **✓ on the field** | ✓ column | ✓ column | ✓ column | ✗ |
| **Officers / directors** | **✓ (officer-vs-director only)** | ✗ | partial (chairman) | **UNKNOWN** | **UNKNOWN** |
| Registered agent (excluded by §6) | ✓ separate dataset | ✓ inline | ✓ inline | ✓ inline | likely inline |
| Declared website | ✗ | ✗ | ✗ | ✗ (per-record registry link) | ✗ |
| Person email | ✗ | ✗ | ✗ | ✗ | ✗ |
| Incremental change feed | ✗ documented | UNKNOWN | partial (`k4vb-judh`, 30-day) | ✗ | ✗ |
| Numeric rate limit published | ✗ | ✗ | ✗ | ✗ | ✗ |
| **Registry access cost** | **UNKNOWN** | **UNKNOWN** | **UNKNOWN** | **UNKNOWN** | **UNKNOWN** |
| Access cost basis | no price published and no official statement that access is free — in all five states | | | | |
| **Marketing reuse permitted** | **UNKNOWN** | **UNKNOWN** | **UNKNOWN** | **UNKNOWN** | **UNKNOWN** |

### 5.2 Two findings that apply to every state examined

**No state register examined publishes a person-level email address for an officer or director.**
Across all five verified states and California's documented field list, zero person emails exist.
California states it explicitly: "Personal information such as telephone numbers, email addresses
and social security numbers of business entity members … is not made of record". Connecticut's
`business_email_address` is an **organization** mailbox and its Agents dataset `email` is an
**agent** mailbox; both are excluded by the accepted mailbox policy and §6.

**INFERENCE, and the central architectural consequence of this phase — stated at the width the
evidence actually supports:** across the **six** state schemas inspected (CO, CT, NY, OR, PA plus
California's documented field list), the register delivers organization identity, industry,
geography and *names of officers*, and **no inspected schema contains a person email field**. This
is a documented absence in inspected schemas, **not** a nationwide finding: 44 states' schemas were
not inspected and their person-email availability is **UNKNOWN**.

The design consequence holds regardless, because it is driven by the states that *are* candidates:
for any adapter built on an inspected schema, email attribution must come from the organization's
own verified website through the accepted named-mailbox evidence gate. A plan that assumes a
registry email field in **Connecticut or Colorado** is unimplementable on the inspected evidence;
whether some uninspected state publishes one is an open question, and a cheap one to answer if a
state ever becomes a candidate.

**No inspected state schema publishes the organization's website either.** Connecticut, Colorado,
New York and Pennsylvania have no URL column at all; Oregon's `business_details` links back to the
registry, not to the company. So the "official website identification" stage of the §2 pipeline
cannot be served by the registry in **any of the five verified states** and must use the existing
approved search providers. Availability in uninspected states is **UNKNOWN**.

---

## 6. Complete source inventory

Every URL this phase requested, with the outcome. Reproducible as recorded.

### 6.1 Catalogue and platform

| URL | Outcome |
| --- | --- |
| `https://api.us.socrata.com/api/catalog/v1?ids=4ykn-tg5h` | 200, 16 188 B |
| `https://api.us.socrata.com/api/catalog/v1?q=<10 queries>&only=dataset&limit=100` | 200 ×10 |
| `https://dev.socrata.com/docs/app-tokens` | 200 |
| `https://dev.socrata.com/docs/queries/` · `/docs/queries/page` · `/docs/endpoints` · `/docs/functions/` | 200 |
| `https://dev.socrata.com/docs/throttling` | 200, redirect stub to `/docs/app-tokens` |
| `https://dev.socrata.com/docs/paging` | **404** |

### 6.2 State portal metadata and policy

| URL | Outcome |
| --- | --- |
| `https://data.ct.gov/api/views/{n7gp-d28j,ka36-64k6,qh2m-n44y}.json` | 200 — 113 765 / 48 285 / 13 683 B |
| `https://data.ny.gov/api/views/{n9v6-gdp6,63wc-4exh,k4vb-judh}.json` | 200 — 62 476 / 51 068 / 101 765 B |
| `https://data.oregon.gov/api/views/{tckn-sxa6,esjy-u4fc}.json` | 200 — 35 361 / 34 143 B |
| `https://data.pa.gov/api/views/xvd7-5r2c.json` | 200 — 43 674 B |
| `https://{data.ct.gov,data.colorado.gov,data.ny.gov,data.oregon.gov,data.pa.gov}/robots.txt` | 200 ×5, identical rule bodies |
| `https://data.ct.gov/terms` · `https://data.colorado.gov/terms` | 200 |
| `https://data.ny.gov/dataset/OPEN-NY-Terms-Of-Use/77gx-ii52` | 200, body did not render |
| `https://data.ny.gov/download/77gx-4qq7/application/pdf` | **404** |
| `https://data.{ct,colorado}.gov/.../about_data` (4 pages) | 200, JavaScript-rendered, navigation only |

### 6.3 Agency pages

| URL | Outcome |
| --- | --- |
| `https://business.ct.gov/` | 200 |
| `https://portal.ct.gov/datapolicy?language=en_US` | 200, no reuse terms |
| `https://portal.ct.gov/sots/business-services/business-services-home` | **404** |
| `https://dos.ny.gov/division-corporations-state-records-and-uniform-commercial-code` | 200 |
| `https://www.sos.ca.gov/business-programs/business-entities/information-requests` | 200 |
| `https://www.sos.ca.gov/business-programs/business-entities/forms/` | 200 |
| `https://www.sos.ca.gov/business-programs/business-entities/order-copies-records` | **404** |
| `https://bizfileonline.sos.ca.gov/search/business` | 200, 0 B of content |
| `https://www.coloradosos.gov/pubs/business/businessHome.html` and two further CO SOS pages | **403** |
| `https://data.colorado.gov/Business/Colorado-Business-Entities/4ykn-tg5h` | 200, JS-rendered |
| `https://www.sos.state.tx.us/corp/{sosda/index,businessdata}.shtml`, `https://www.sos.texas.gov/corp/businessdata.shtml`, `https://comptroller.texas.gov/taxes/franchise/` | **DNS resolution failure**, two independent clients |
| `https://dos.fl.gov/sunbiz/`, `https://dos.fl.gov/sunbiz/other-services/data-downloads/`, `https://search.sunbiz.org/Inquiry/CorporationSearch/ByName` | **403** |
| `https://catalog.data.gov/api/3/action/package_search` | **404** — the federal CKAN API did not answer; not pursued |
| 50 state registry portals (§3.2) | one GET each, as tabled |

---

## 7. What this matrix does not establish

Stated plainly, because the temptation to over-read a long document is real.

1. **No state's marketing or commercial reuse permission is established.** Five states' technical
   routes are verified; zero states' outreach permission is. This is the binding gate.
2. **Forty-five states are UNKNOWN**, not unsupported. The catalogue method found what it found.
3. **Texas is entirely unassessed** — DNS failure, not a finding about Texas.
4. **Florida's bulk-data product is neither confirmed nor ruled out** — the documentation page is
   behind a 403 that was not circumvented.
5. **California's officer data is real and its access route is not.** Richest role fields found,
   no documented machine-readable route.
6. **No value vocabulary is established for any status, entity-type, designation, party-type or
   associated-name-type field in any state.** Establishing them requires reading records, which is
   not authorized. Every status or role filter in the MVP proposal is therefore specified
   structurally and cannot be *written* until a separately approved step establishes the values.
7. **No row counts or yield figures are established.** Colorado's 1 327 227 is the publisher's
   initial-publish figure, not a current count and not a count of qualifying organizations.
8. **No numeric rate limit is established anywhere.** `Crawl-delay: 1` is a self-imposed ceiling
   derived from a robots directive, not an operator allowance.
9. **No registry access price is established anywhere.** Five states publish no fee *and* no
   statement that access is free. The operating cost of every candidate is **UNKNOWN**, and this
   document contains no zero-price finding for any state.
10. **No state's automated-access permission is established.** A permissive `robots.txt` is not a
    permission to reuse data commercially. Observed HTTP behaviour and legal permission are
    separate axes, and this document establishes facts only on the first.
11. **Nothing here is a nationwide finding.** Every schema-level statement is scoped to the six
    schemas inspected; every access statement is scoped to one date and one network. Claims about
    the other 44 states, or about what those hosts would do from elsewhere, are **UNKNOWN**.

---

## 8. Proposed catalogue transitions — documentation only, not applied

Per §10 the runtime capability catalogue is unchanged. If the CTO accepts this matrix, a later
authorized change would move five rows from `NOT_ASSESSED` to `DOCUMENTATION_VERIFIED`
(CT, CO, NY, OR, PA) and would populate, for each, `issuingAgencyName`, `officialSourceUrl`,
`registerDisplayName`, `channel`, the `search` and `fields` maps, `freshness.mode`, and the
`licence` and `access` records — with every unestablished slot left `null` or `"UNKNOWN"` exactly
as the fail-closed builder leaves them today.

No row may move to `IMPLEMENTABLE` on this evidence, because **three** independent slots are
`UNKNOWN` for all five states:

- `licence.marketingReusePermitted` — no source grants commercial/marketing reuse;
- `access.automatedAccessPermitted` — no source grants automated access as a permission;
- `access.monetaryCostCentsPerCall` — no source establishes a price, and absence of a fee is not a
  zero.

`IMPLEMENTED` and `LIVE_VERIFIED` remain refused.
