// Read-only exact-tree consumer inventory. No database or external transport.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
const baseline = "16394088fed0df8675613ac13a91fd9d0afefe3a";
const root = resolve(process.argv[2] ?? ".");
const git = args => execFileSync("git", ["-C", root, ...args], {encoding:"utf8", maxBuffer:16*1024*1024});
if (git(["rev-parse","HEAD"]).trim() !== baseline) throw Error("Unexpected inventory baseline");
if (git(["status","--porcelain","--untracked-files=no"]).trim()) throw Error("Tracked baseline changed");
const files = git(["ls-tree","-r","-z",baseline]).split("\0").filter(Boolean).map(row=>{
  const [meta,path] = row.split("\t"), [mode,type,blob] = meta.split(" ");
  return {path,mode,type,blob};
}).filter(f=>f.type==="blob" && (
  /^(server|src|web|scripts|test)\/.*\.(?:js|mjs|cjs|ts|tsx)$/.test(f.path) ||
  /^prisma\/(?:schema\.prisma|migrations\/.*\/migration\.sql)$/.test(f.path) ||
  /^(?:\.github\/workflows\/.*\.ya?ml|docs\/.*\.md)$/.test(f.path)));
const patterns = {
  task: /\btaskId\b|\bResearchCampaignTask\b|\bresearchCampaignTask\b|\b(?:tasks|task)\s*:\s*[{[]|\btask\.(?:id|campaignId|status)\b/,
  citation: /\bcitationUrl\b|\bresearchCitationUrl\b|\bgrounding(?:ResolvedUrl|Provenance|Status|Code)\b|\bpersonSource(?:Url|Provenance|VerifiedAt)\b|\bsourceId\b|\bprovenance\b/i,
  observation: /\bResearchCampaignObservation\b|\bresearchCampaignObservation\b|\bpersonSourceFingerprint\b|\bpersonSourceJobSnapshot\b|\bobservations\s*:\s*[{[]|\bobservationId\b/,
};
function disposition(path) {
  if (path.startsWith("test/")) return "Regression fixtures and old/new mode parity; preserve existing assertions.";
  if (path.startsWith("prisma/migrations/")) return "Historical migration evidence only; never edit applied bytes.";
  if (path.startsWith("docs/")) return "Documentation only; reconcile semantics before rollout.";
  if (path.startsWith(".github/")) return "CI/release fixture and coverage boundary; no deploy from inventory.";
  if (path === "prisma/schema.prisma") return "Conditional nullability, composite FK, cardinality and generated-client compatibility.";
  if (/research-campaign-(?:slice|worker|leases|reconciliation|observations|planner|run-approval)|research-approved-runner|research-adaptive-discovery/.test(path)) return "Discovery-only: exclude source-only rows; never count admitted rows or create historical tasks.";
  if (/research-person-source|research-source-allocation|research-source-domain-feedback|research-full-run/.test(path)) return "Canonical source path: explicit origin/arm validation; legacy digest unchanged; old-worker deny; no continuation.";
  if (/research-grounding|research-observation-email|research-email-triage|research-manual-sources/.test(path)) return "Distinct provenance; deny legacy discovery/grounding/triage for source-only; no fabricated success.";
  if (/research-contact|candidate-|research-observation-contact|research-qualified/.test(path)) return "Independent evidence/qualification and tenant dedup; no provenance shortcut.";
  if (/research-funnel|research-run-progress|research-run-timing|reconciliation|smoke|web\/|src\/research-review|server\/index\.js/.test(path)) return "Reader/audit/API/UI: distinguish origin and unknowns, filter old reads; retention/export review.";
  return "Inspect actual data flow; generic citation helpers retain provider-citation semantics unless explicitly adapted.";
}
const rows=files.map(f=>{
  const lines=readFileSync(resolve(root,f.path),"utf8").split(/\r?\n/);
  const hits=Object.fromEntries(Object.entries(patterns).map(([key,re])=>[
    key,lines.flatMap((line,i)=>re.test(line)?[i+1]:[]),
  ]));
  return {path:f.path,blob:f.blob,lineCount:lines.length,hits,disposition:disposition(f.path)};
});
const matching=rows.filter(r=>Object.values(r.hits).some(x=>x.length));
const summary={baseline,trackedFiles:files.length,scannedFiles:rows.length,matchedFiles:matching.length,rows};
if (rows.length!==files.length || !matching.some(r=>r.path==="prisma/schema.prisma") ||
  !matching.some(r=>r.path==="server/research-person-source-executor.js")) throw Error("Incomplete inventory");
const output=process.argv[3]??"rd05-consumer-inventory.json";
writeFileSync(output,JSON.stringify(summary,null,2)+"\n");
console.log(JSON.stringify({baseline,trackedFiles:files.length,scannedFiles:rows.length,matchedFiles:matching.length}));
for(const r of matching) console.log([r.path,r.blob,
  ...Object.entries(r.hits).map(([k,v])=>k+"="+(v.join(",")||"-")),r.disposition].join(" | "));
console.log("RD05 complete tracked-scope lexical inventory emitted; indirect aliases and semantic dispositions require CTO review.");
