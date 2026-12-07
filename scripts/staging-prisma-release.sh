#!/usr/bin/env bash
# Staging-only, single-approved-migration release. Runs only from protected GitHub Environment.
set -euo pipefail
umask 077
fail() { echo "::error::$1"; exit 1; }

[[ "${GITHUB_EVENT_NAME:-}" == workflow_dispatch || "${GITHUB_EVENT_NAME:-}" == workflow_run ]] || fail 'Unsupported release event'
[[ "${GITHUB_REF:-}" == refs/heads/main ]] || fail 'Release must run from main'
[[ "${GITHUB_RUN_ATTEMPT:-}" == 1 ]] || fail 'A release attempt may not be replayed; reconcile the previous attempt'
[[ "${TARGET_SHA:-}" =~ ^[0-9a-f]{40}$ && "${GITHUB_SHA:-}" == "$TARGET_SHA" ]] || fail 'Target SHA does not match the workflow event'
[[ "${RENDER_SERVICE_ID:-}" == srv-dbpbv3on74is73dh4ep0 ]] || fail 'Wrong Render service'
[[ "${APPROVED_MIGRATION:-}" == 20261207120000_ai99_b2b_organization_discovery ]] || fail 'Migration is outside the one-time release allowlist'
[[ "${APPROVED_CHECKSUM:-}" =~ ^[0-9a-f]{64}$ ]] || fail 'Missing canonical migration checksum'
for name in DATABASE_URL DIRECT_URL STAGING_RUNTIME_DIRECT_URL NEON_RELEASE_API_KEY RENDER_MAINTENANCE_API_KEY; do
  [[ -n "${!name:-}" ]] || fail "Missing release secret: $name"
done
[[ "$DATABASE_URL" == "$DIRECT_URL" ]] || fail 'Direct migration-owner URL required'
command -v psql >/dev/null || fail 'PostgreSQL client missing'
command -v jq >/dev/null || fail 'jq missing'

node --input-type=module <<'JS'
const expected = [
  ['DATABASE_URL', 'ai98_staging_migration_owner'],
  ['STAGING_RUNTIME_DIRECT_URL', 'ai98_staging_runtime'],
];
for (const [key, role] of expected) {
  const u = new URL(process.env[key]);
  if (!['postgres:', 'postgresql:'].includes(u.protocol) ||
      u.hostname !== 'ep-icy-voice-baii9xch.c-8.eu-central-1.aws.neon.tech' ||
      u.pathname !== '/snapycall_pilot' ||
      decodeURIComponent(u.username) !== role ||
      !['require', 'verify-full'].includes(u.searchParams.get('sslmode')) ||
      u.searchParams.has('options')) {
    throw new Error(\`Unapproved staging connection for ${key}\`);
  }
}
JS

work="$(mktemp -d)"
suspended=0
migration_started=0
cleanup() {
  local status=$?
  if (( status != 0 && suspended == 1 )); then
    echo '::warning::Release failed. The migration is additive and transactional; restoring the previous application service while retaining the recovery checkpoint.'
    curl --fail --silent --show-error --max-time 60 \
      -X POST -H "Authorization: Bearer $RENDER_MAINTENANCE_API_KEY" \
      "https://api.render.com/v1/services/$RENDER_SERVICE_ID/resume" >/dev/null || \
      echo '::error::Automatic resume failed; staging service may remain suspended.'
    if (( migration_started == 1 )); then
      echo '::error::Migration attempt requires Prisma history reconciliation before another release; no automatic migration retry was attempted.'
    fi
  fi
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT

owner() { psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -At "$@"; }
runtime() { psql "$STAGING_RUNTIME_DIRECT_URL" -X -v ON_ERROR_STOP=1 -At "$@"; }
render() { curl --fail --silent --show-error --max-time 60 -H "Authorization: Bearer $RENDER_MAINTENANCE_API_KEY" "$@"; }
neon() { curl --fail --silent --show-error --max-time 60 -H "Authorization: Bearer $NEON_RELEASE_API_KEY" "$@"; }
service="https://api.render.com/v1/services/$RENDER_SERVICE_ID"
project="https://console.neon.tech/api/v2/projects/shiny-forest-27088168"
staging="br-autumn-math-baamjbne"
fresh() {
  local current
  current="$(git ls-remote origin refs/heads/main | awk '{print $1}')"
  [[ "$current" == "$TARGET_SHA" ]] || fail "Main advanced to $current; refusing stale release"
}

migration_file="prisma/migrations/$APPROVED_MIGRATION/migration.sql"
[[ -f "$migration_file" ]] || fail 'Approved migration file is missing'
actual_checksum="$(sha256sum "$migration_file" | awk '{print $1}')"
[[ "$actual_checksum" == "$APPROVED_CHECKSUM" ]] || fail 'Migration checksum differs from the workflow-approved blob'

inventory() {
  owner -c "SELECT migration_name || ' ' || checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name"
}
expected_inventory() {
  for f in prisma/migrations/*/migration.sql; do
    printf '%s %s\n' "$(basename "$(dirname "$f")")" "$(sha256sum "$f" | awk '{print $1}')"
  done | LC_ALL=C sort
}
[[ "$(owner -c "SELECT current_database() || ':' || current_user || ':' || session_user")" == snapycall_pilot:ai98_staging_migration_owner:ai98_staging_migration_owner ]] || fail 'Migration-owner identity mismatch'
[[ "$(runtime -c "SELECT current_database() || ':' || current_user || ':' || session_user")" == snapycall_pilot:ai98_staging_runtime:ai98_staging_runtime ]] || fail 'Runtime identity mismatch'
[[ "$(owner -c "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL")" == 0 ]] || fail 'Unfinished or rolled-back migration history requires reconciliation'
expected_inventory > "$work/expected"
inventory > "$work/before"
comm -23 "$work/before" "$work/expected" > "$work/drift"
[[ ! -s "$work/drift" ]] || fail 'Applied migration checksum/history drift'
comm -13 "$work/before" "$work/expected" > "$work/pending"
pending_count="$(wc -l < "$work/pending" | tr -d ' ')"
if [[ "$pending_count" == 1 ]]; then
  [[ "$(cat "$work/pending")" == "$APPROVED_MIGRATION $APPROVED_CHECKSUM" ]] || fail 'Pending migration does not match the one-time allowlist'
  migration_required=1
elif [[ "$pending_count" == 0 ]]; then
  [[ "$(owner -c "SELECT count(*) FROM _prisma_migrations WHERE migration_name='$APPROVED_MIGRATION' AND finished_at IS NOT NULL AND rolled_back_at IS NULL AND checksum='$APPROVED_CHECKSUM'")" == 1 ]] || fail 'No pending migration exists but the approved migration is not recorded as applied'
  migration_required=0
else
  fail 'More than one unapplied migration; refusing an unreviewed migration batch'
fi

neon "$project/branches/$staging" | jq -e --arg b "$staging" '.branch.id == $b and .branch.name == "pilot-staging" and .branch.default == false and .branch.current_state == "ready"' >/dev/null
render "$service" | jq -e '.autoDeploy == "no" and .autoDeployTrigger == "off" and .branch == "main" and .suspended == "not_suspended" and .serviceDetails.plan == "free"' >/dev/null

drain() {
  [[ "$(owner -c 'SELECT count(*) FROM "ResearchRunLease" WHERE "releasedAt" IS NULL AND "expiresAt" > now()')" == 0 ]] || fail 'Active research run lease'
  [[ "$(owner -c "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory'")" == 0 ]] || fail 'Advisory lock present'
  [[ "$(owner -c "SELECT count(*) FROM \"ResearchCampaignTask\" WHERE status = 'RUNNING' AND (\"leaseUntil\" IS NULL OR \"leaseUntil\" > now())")" == 0 ]] || fail 'Active campaign task'
  [[ "$(owner -c "SELECT count(*) FROM \"ResearchPersonSourceJob\" WHERE status = 'RUNNING' AND (\"leaseUntil\" IS NULL OR \"leaseUntil\" > now())")" == 0 ]] || fail 'Active person-source job'
  local balance
  balance="$(owner -c "SELECT count(*) || ':' || coalesce(sum(\"reservedCents\"),0) FROM \"ResearchSpendReservation\" WHERE status = 'RESERVED'")"
  [[ "$balance" == 0:0 || ( "$balance" == 1:3 && "${DEFER_THREE_CENTS:-}" == true ) ]] || fail 'Unexpected financial reservation; expected only the approved 3-cent deferral'
  local outbox
  outbox="$(owner -c "SELECT count(*) || ':' || coalesce(sum(\"estimatedHeldCents\"),0) FROM \"ResearchReconciliationOutbox\" WHERE status = 'PENDING'")"
  [[ "$outbox" == 0:0 || ( "$outbox" == 1:3 && "${DEFER_THREE_CENTS:-}" == true ) ]] || fail 'Unexpected reconciliation outbox state'
}
drain
fresh

# A recovery branch is a point-in-time copy-on-write checkpoint of the exact
# suspended staging branch. Verify data, schema, role membership and effective
# ACL parity over independent direct connections before any DDL is permitted.
render -X POST "$service/suspend" >/dev/null
for i in {1..30}; do
  state="$(render "$service" | jq -r '.suspended')"
  [[ "$state" == suspended ]] && break
  sleep 5
done
[[ "$state" == suspended ]] || fail 'Render staging service did not suspend'
suspended=1
drain
[[ "$(owner -c "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend' AND (state IS NULL OR state <> 'idle')")" == 0 ]] || fail 'Staging database still has active client transactions'

# Persist immutable before-state evidence for non-B2B table contents and the
# existing financial hold. The known reservation is retained, never settled.
owner -c "SELECT (SELECT count(*) || ':' || coalesce(sum(\"reservedCents\"),0) FROM \"ResearchSpendReservation\" WHERE status='RESERVED') || ':' || (SELECT count(*) || ':' || coalesce(sum(\"estimatedHeldCents\"),0) FROM \"ResearchReconciliationOutbox\" WHERE status='PENDING')" > "$work/financial-before"
[[ "$(cat "$work/financial-before")" == 1:3:1:3 ]] || fail 'The approved 3-cent reservation/outbox state changed'

schema_snapshot() {
  local url="$1" out="$2"
  psql "$url" -X -v ON_ERROR_STOP=1 -At -F '|' -c "
    SELECT 'relation', n.nspname, c.relname, c.relkind::text
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
    UNION ALL
    SELECT 'column', n.nspname || '.' || c.relname,
      a.attnum::text || ':' || a.attname,
      format_type(a.atttypid,a.atttypmod) || ':' || a.attnotnull::text || ':' || coalesce(pg_get_expr(ad.adbin,ad.adrelid),'')
      FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
      LEFT JOIN pg_attrdef ad ON ad.adrelid=a.attrelid AND ad.adnum=a.attnum
      WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND a.attnum>0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'index', n.nspname || '.' || t.relname, i.relname, pg_get_indexdef(i.oid)
      FROM pg_index x JOIN pg_class i ON i.oid=x.indexrelid
      JOIN pg_class t ON t.oid=x.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
    UNION ALL
    SELECT 'constraint', n.nspname || '.' || c.relname, con.conname, pg_get_constraintdef(con.oid,true)
      FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
    ORDER BY 1,2,3,4
  " | LC_ALL=C sort > "$out"
}
data_snapshot() {
  local url="$1" out="$2" query_file="$work/data-queries.sql"
  psql "$url" -X -v ON_ERROR_STOP=1 -At -c "
    SELECT statement
    FROM (
      SELECT format(
        'SELECT %L || chr(9) || count(*)::text || chr(9) || md5(coalesce(string_agg(md5(to_jsonb(t)::text), %s ORDER BY md5(to_jsonb(t)::text)), %s)) FROM %I.%I t;',
        schemaname || '.' || tablename, quote_literal(''), quote_literal(''), schemaname, tablename) AS statement
      FROM pg_tables
      WHERE schemaname='public' AND tablename <> '_prisma_migrations'
      UNION ALL
      SELECT format(
        'SELECT %L || chr(9) || coalesce(last_value::text, %s) FROM pg_sequences WHERE schemaname=%L AND sequencename=%L;',
        schemaname || '.' || sequencename, quote_literal('NULL'), schemaname, sequencename) AS statement
      FROM pg_sequences
    ) snapshots
    ORDER BY statement
  " > "$query_file"
  psql "$url" -X -v ON_ERROR_STOP=1 -At -f "$query_file" | LC_ALL=C sort > "$out"
}
acl_snapshot() {
  local url="$1" out="$2"
  psql "$url" -X -v ON_ERROR_STOP=1 -At -F '|' -c "
    SELECT 'role', rolname, rolsuper::text, rolinherit::text, rolcreaterole::text, rolcreatedb::text, rolcanlogin::text, rolreplication::text, rolbypassrls::text
      FROM pg_roles
    UNION ALL
    SELECT 'membership', r.rolname, m.rolname, am.admin_option::text, '', '', '', '', ''
      FROM pg_auth_members am JOIN pg_roles r ON r.oid=am.roleid JOIN pg_roles m ON m.oid=am.member
    UNION ALL
    SELECT 'table_acl', n.nspname, c.relname, coalesce(c.relacl::text,''), '', '', '', '', ''
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
    UNION ALL
    SELECT 'schema_acl', nspname, coalesce(nspacl::text,''), '', '', '', '', '', ''
      FROM pg_namespace WHERE nspname NOT IN ('pg_catalog','information_schema') AND nspname NOT LIKE 'pg_toast%'
    UNION ALL
    SELECT 'column_acl', n.nspname, c.relname, a.attname || ':' || coalesce(a.attacl::text,''), '', '', '', '', ''
      FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE a.attnum>0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
        AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
    UNION ALL
    SELECT 'database_acl', datname, coalesce(datacl::text,''), '', '', '', '', '', ''
      FROM pg_database WHERE datname=current_database()
    UNION ALL
    SELECT 'database_effective', r.rolname, current_database(),
      has_database_privilege(r.rolname,current_database(),'CONNECT')::text,
      has_database_privilege(r.rolname,current_database(),'CREATE')::text,
      has_database_privilege(r.rolname,current_database(),'TEMP')::text, '', '', ''
      FROM pg_roles r WHERE r.rolname IN ('ai98_staging_runtime','ai98_runtime_login')
    UNION ALL
    SELECT 'schema_effective', r.rolname, n.nspname,
      has_schema_privilege(r.rolname,n.oid,'USAGE')::text,
      has_schema_privilege(r.rolname,n.oid,'CREATE')::text, '', '', '', ''
      FROM pg_roles r CROSS JOIN pg_namespace n
      WHERE r.rolname IN ('ai98_staging_runtime','ai98_runtime_login')
        AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
    UNION ALL
    SELECT 'default_acl', coalesce(defaclrole::regrole::text,''), coalesce(defaclnamespace::regnamespace::text,''), defaclobjtype::text, coalesce(defaclacl::text,''), '', '', '', ''
      FROM pg_default_acl
    ORDER BY 1,2,3,4
  " | LC_ALL=C sort > "$out"
}
schema_snapshot "$DATABASE_URL" "$work/schema-before"
data_snapshot "$DATABASE_URL" "$work/data-before"
acl_snapshot "$DATABASE_URL" "$work/acl-before"

expiry="$(date -u -d '+24 hours' +%FT%TZ)"
recovery_name="staging-release-recovery-$GITHUB_RUN_ID"
body="$(jq -nc --arg name "$recovery_name" --arg parent "$staging" '{branch:{name:$name,parent_id:$parent},endpoints:[{type:"read_write"}]}')"
recovery="$(neon -X POST -H 'Content-Type: application/json' --data "$body" "$project/branches" | jq -er '.branch.id')"
[[ "$recovery" =~ ^br-[a-z0-9-]+$ && "$recovery" != "$staging" ]] || fail 'Invalid recovery branch ID'
expiry_body="$(jq -nc --arg expires "$expiry" '{branch:{expires_at:$expires}}')"
neon -X PATCH -H 'Content-Type: application/json' --data "$expiry_body" "$project/branches/$recovery" >/dev/null
printf 'Recovery branch: %s (requested expiry %s)\n' "$recovery" "$expiry" >> "$GITHUB_STEP_SUMMARY"
for i in {1..30}; do
  if neon "$project/branches/$recovery" | jq -e --arg parent "$staging" --arg expires "$expiry" '.branch.parent_id == $parent and .branch.current_state == "ready" and (.branch.parent_lsn != null) and (.branch.expires_at != null)' >/dev/null; then break; fi
  sleep 5
done
neon "$project/branches/$recovery" | jq -e --arg parent "$staging" '.branch.parent_id == $parent and .branch.current_state == "ready" and (.branch.parent_lsn != null) and (.branch.expires_at != null)' >/dev/null || fail 'Recovery checkpoint is not ready, lacks parent LSN, or has no TTL'

recovery_owner="$(neon "$project/connection_uri?branch_id=$recovery&database_name=snapycall_pilot&role_name=ai98_staging_migration_owner&pooled=false" | jq -er '.uri')"
recovery_runtime="$(neon "$project/connection_uri?branch_id=$recovery&database_name=snapycall_pilot&role_name=ai98_staging_runtime&pooled=false" | jq -er '.uri')"
for spec in "$recovery_owner:ai98_staging_migration_owner" "$recovery_runtime:ai98_staging_runtime"; do
  uri="${spec%:*}"; role="${spec##*:}"
  node -e 'const u=new URL(process.argv[1]); if (!["postgres:","postgresql:"].includes(u.protocol) || decodeURIComponent(u.username)!==process.argv[2] || u.pathname!=="/snapycall_pilot" || u.searchParams.get("sslmode")!=="require") process.exit(1)' "$uri" "$role" || fail 'Recovery connection identity mismatch'
done
schema_snapshot "$recovery_owner" "$work/schema-recovery"
data_snapshot "$recovery_owner" "$work/data-recovery"
acl_snapshot "$recovery_owner" "$work/acl-recovery"
cmp -s "$work/schema-before" "$work/schema-recovery" || fail 'Recovery schema parity failed'
cmp -s "$work/data-before" "$work/data-recovery" || fail 'Recovery data parity failed'
cmp -s "$work/acl-before" "$work/acl-recovery" || fail 'Recovery role/ACL parity failed'
[[ "$(psql "$recovery_runtime" -X -v ON_ERROR_STOP=1 -At -c "SELECT current_database() || ':' || current_user || ':' || session_user")" == snapycall_pilot:ai98_staging_runtime:ai98_staging_runtime ]] || fail 'Recovery runtime identity mismatch'

fresh
if (( migration_required == 1 )); then
  migration_started=1
  npm run db:deploy
fi

[[ "$(owner -c "SELECT count(*) FROM _prisma_migrations WHERE migration_name='$APPROVED_MIGRATION' AND finished_at IS NOT NULL AND rolled_back_at IS NULL AND checksum='$APPROVED_CHECKSUM'")" == 1 ]] || fail 'Canonical migration is not recorded as successfully applied'
[[ "$(owner -c "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename IN ('B2bDiscoveryCampaign','B2bOrganizationObservation')")" == 2 ]] || fail 'B2B tables missing after migration'
[[ "$(owner -c "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN pg_roles r WHERE n.nspname='public' AND c.relname IN ('B2bDiscoveryCampaign','B2bOrganizationObservation') AND r.rolname IN ('ai98_staging_runtime','ai98_runtime_login') AND (has_table_privilege(r.rolname,c.oid,'SELECT') OR has_table_privilege(r.rolname,c.oid,'INSERT') OR has_table_privilege(r.rolname,c.oid,'UPDATE') OR has_table_privilege(r.rolname,c.oid,'DELETE') OR has_table_privilege(r.rolname,c.oid,'TRUNCATE') OR has_table_privilege(r.rolname,c.oid,'TRIGGER') OR has_table_privilege(r.rolname,c.oid,'REFERENCES') OR EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND (has_column_privilege(r.rolname,c.oid,a.attnum,'SELECT') OR has_column_privilege(r.rolname,c.oid,a.attnum,'INSERT') OR has_column_privilege(r.rolname,c.oid,a.attnum,'UPDATE') OR has_column_privilege(r.rolname,c.oid,a.attnum,'REFERENCES'))))")" == 0 ]] || fail 'Restricted runtime unexpectedly has B2B table or column privileges'
[[ "$(owner -c "SELECT (SELECT count(*) || ':' || coalesce(sum(\"reservedCents\"),0) FROM \"ResearchSpendReservation\" WHERE status='RESERVED') || ':' || (SELECT count(*) || ':' || coalesce(sum(\"estimatedHeldCents\"),0) FROM \"ResearchReconciliationOutbox\" WHERE status='PENDING')")" == "$(cat "$work/financial-before")" ]] || fail 'Approved financial reservation/outbox changed during migration'

# The migration is additive. Existing application table contents and ACLs must
# remain byte-for-byte equivalent; the two new B2B tables are excluded.
data_snapshot "$DATABASE_URL" "$work/data-after"
grep -vE '^public\.(B2bDiscoveryCampaign|B2bOrganizationObservation)[[:space:]]' "$work/data-after" > "$work/data-after-existing"
grep -vE '^public\.(B2bDiscoveryCampaign|B2bOrganizationObservation)[[:space:]]' "$work/data-before" > "$work/data-before-existing"
cmp -s "$work/data-before-existing" "$work/data-after-existing" || fail 'Existing application data changed'
acl_snapshot "$DATABASE_URL" "$work/acl-after"
grep -vE '^table_acl\|public\|B2b' "$work/acl-after" > "$work/acl-after-existing"
cmp -s "$work/acl-before" "$work/acl-after-existing" || fail 'Existing role/ACL state changed'

fresh
render -X POST "$service/resume" >/dev/null
for i in {1..30}; do
  state="$(render "$service" | jq -r '.suspended')"
  [[ "$state" == not_suspended ]] && break
  sleep 5
done
[[ "$state" == not_suspended ]] || fail 'Render staging service did not resume'
suspended=0
echo 'deploy=true' >> "$GITHUB_OUTPUT"
echo '## Staging Prisma migration successful' >> "$GITHUB_STEP_SUMMARY"
printf -- '- Commit: \`%s\`\n' "$TARGET_SHA" >> "$GITHUB_STEP_SUMMARY"
printf -- '- Migration: \`%s\`\n' "$APPROVED_MIGRATION" >> "$GITHUB_STEP_SUMMARY"
printf -- '- Recovery checkpoint: \`%s\`\n' "$recovery" >> "$GITHUB_STEP_SUMMARY"
echo '- 3-cent reservation: unchanged and still RESERVED' >> "$GITHUB_STEP_SUMMARY"
