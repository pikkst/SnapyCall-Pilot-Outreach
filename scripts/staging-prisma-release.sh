#!/usr/bin/env bash
# Staging-only, explicit single-migration release. Never run from a PR.
set -euo pipefail
umask 077
fail() { echo "::error::$1"; exit 1; }
[[ "${GITHUB_EVENT_NAME:-}" == workflow_dispatch && "${GITHUB_REF:-}" == refs/heads/main && "${GITHUB_RUN_ATTEMPT:-}" == 1 ]] || fail 'Fresh main dispatch required'
[[ "${TARGET_SHA:-}" == "${GITHUB_SHA:-}" ]] || fail 'Dispatch SHA mismatch'
[[ "${RENDER_SERVICE_ID:-}" == srv-dbpbv3on74is73dh4ep0 ]] || fail 'Wrong service'
[[ "${APPROVED_MIGRATION:-}" =~ ^[0-9]{14}_[a-z0-9_]+$ && "${APPROVED_CHECKSUM:-}" =~ ^[0-9a-f]{64}$ ]] || fail 'Invalid migration approval'
for name in DATABASE_URL DIRECT_URL STAGING_RUNTIME_DIRECT_URL NEON_RELEASE_API_KEY RENDER_MAINTENANCE_API_KEY; do
  [[ -n "${!name:-}" ]] || fail "Missing release secret: $name"
done
[[ "$DATABASE_URL" == "$DIRECT_URL" ]] || fail 'Direct owner URL required'
command -v psql >/dev/null || fail 'psql missing'
node --input-type=module <<'JS'
for (const [key, role] of [['DATABASE_URL','ai98_staging_migration_owner'], ['STAGING_RUNTIME_DIRECT_URL','ai98_staging_runtime']]) {
  const u = new URL(process.env[key]);
  if (u.hostname !== 'ep-icy-voice-baii9xch.c-8.eu-central-1.aws.neon.tech' || u.pathname !== '/snapycall_pilot' || decodeURIComponent(u.username) !== role || !['postgres:', 'postgresql:'].includes(u.protocol) || !['require','verify-full'].includes(u.searchParams.get('sslmode')) || u.searchParams.has('options')) throw new Error('Unapproved staging connection');
}
JS
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
owner() { PGDATABASE="$DATABASE_URL" psql -X -v ON_ERROR_STOP=1 -At "$@"; }
runtime() { PGDATABASE="$STAGING_RUNTIME_DIRECT_URL" psql -X -v ON_ERROR_STOP=1 -At "$@"; }
render() { curl --fail --silent --show-error --max-time 60 -H "Authorization: Bearer $RENDER_MAINTENANCE_API_KEY" "$@"; }
neon() { curl --fail --silent --show-error --max-time 60 -H "Authorization: Bearer $NEON_RELEASE_API_KEY" "$@"; }
service="https://api.render.com/v1/services/$RENDER_SERVICE_ID"
project="https://console.neon.tech/api/v2/projects/shiny-forest-27088168"
staging=br-autumn-math-baamjbne
fresh() { [[ "$(git ls-remote origin refs/heads/main | cut -f1)" == "$TARGET_SHA" ]] || fail 'Main advanced'; }
inventory() {
  owner -c "SELECT migration_name || ' ' || checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name"
}
expected() {
  for f in prisma/migrations/*/migration.sql; do printf '%s %s\n' "$(basename "$(dirname "$f")")" "$(sha256sum "$f" | cut -d' ' -f1)"; done | LC_ALL=C sort
}
[[ "$(owner -c "SELECT current_database() || ':' || current_user || ':' || session_user")" == snapycall_pilot:ai98_staging_migration_owner:ai98_staging_migration_owner ]] || fail 'Owner identity mismatch'
[[ "$(runtime -c "SELECT current_database() || ':' || current_user || ':' || session_user")" == snapycall_pilot:ai98_staging_runtime:ai98_staging_runtime ]] || fail 'Runtime identity mismatch'
[[ "$(owner -c "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL")" == 0 ]] || fail 'Unexpected migration history'
expected > "$work/expected"
inventory > "$work/before"
comm -23 "$work/before" "$work/expected" > "$work/drift"
[[ ! -s "$work/drift" ]] || fail 'Migration checksum/history drift'
[[ "$(comm -13 "$work/before" "$work/expected")" == "$APPROVED_MIGRATION $APPROVED_CHECKSUM" ]] || fail 'Pending migration inventory differs from approval'
neon "$project/branches/$staging" | jq -e --arg b "$staging" '.branch.id == $b and .branch.name == "pilot-staging" and .branch.default == false' >/dev/null
render "$service" | jq -e '.autoDeploy == "no" and .autoDeployTrigger == "off" and .branch == "main" and .suspended == "not_suspended" and .serviceDetails.plan == "free"' >/dev/null
# A previous interrupted release must be reconciled, never blindly retried.
neon "$project/branches" | jq -e '[.branches[] | select(.name | startswith("staging-release-recovery-"))] | length == 0' >/dev/null || fail 'Existing recovery reservation requires reconciliation'
npm run db:validate
# No service mutation until independent recovery parity support is available.
fail 'Migration execution not enabled: recovery parity implementation pending'
fresh
# Check before downtime and repeat after fencing.
drain() {
  [[ "$(owner -c 'SELECT count(*) FROM "ResearchRunLease" WHERE "releasedAt" IS NULL AND "expiresAt" > now()')" == 0 ]] || fail 'Active research lease'
  [[ "$(owner -c 'SELECT count(*) FROM pg_locks WHERE locktype = '\''advisory'\''')" == 0 ]] || fail 'Advisory lock present'
  [[ "$(owner -c 'SELECT count(*) FROM "ResearchCampaignTask" WHERE status = '\''RUNNING'\'' AND ("leaseUntil" IS NULL OR "leaseUntil" > now())')" == 0 ]] || fail 'Active task'
  [[ "$(owner -c 'SELECT count(*) FROM "ResearchPersonSourceJob" WHERE status = '\''RUNNING'\'' AND ("leaseUntil" IS NULL OR "leaseUntil" > now())')" == 0 ]] || fail 'Active source job'
  local balance
  balance="$(owner -c 'SELECT count(*) || '\'':'\'' || coalesce(sum("reservedCents"),0) FROM "ResearchSpendReservation" WHERE status = '\''RESERVED'\''')"
  [[ "$balance" == 0:0 || ( "$balance" == 1:3 && "${DEFER_THREE_CENTS:-}" == true ) ]] || fail 'Unapproved financial reservation'
}
drain
echo '::notice::Fencing staging; failure after this point requires controlled recovery.'
render -X POST "$service/suspend" >/dev/null
for i in {1..30}; do
  state="$(render "$service" | jq -r '.suspended')"
  [[ "$state" == suspended ]] && break
  sleep 5
done
[[ "$state" == suspended ]] || fail 'Service not fenced'
drain
# Require no other active backend transaction; unknown visibility fails closed.
[[ "$(owner -c "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend' AND (state IS NULL OR state <> 'idle')")" == 0 ]] || fail 'Backend drain not established'
# Capture a read-only digest of every pre-existing table except Prisma history.
owner -c "SELECT format('SELECT %L || chr(9) || count(*) || chr(9) || md5(coalesce(string_agg(md5(to_jsonb(t)::text),'''' ORDER BY md5(to_jsonb(t)::text)),'''')) FROM %I.%I;', tablename, schemaname, tablename) FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations' ORDER BY tablename" > "$work/fingerprint.sql"
owner -f "$work/fingerprint.sql" > "$work/data-before"
# Effective ACL fingerprint for every existing table and column.
owner -c "SELECT c.relname || ':' || a.attname || ':' || array_to_string(ARRAY(SELECT has_column_privilege('ai98_staging_runtime',c.oid,a.attnum,p)::text FROM unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) p),',') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid WHERE n.nspname='public' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attname" > "$work/acl-before"
expiry="$(date -u -d '+24 hours' +%FT%TZ)"
name="staging-release-recovery-$GITHUB_RUN_ID"
body="$(jq -nc --arg name "$name" --arg parent "$staging" --arg expires "$expiry" '{branch:{name:$name,parent_id:$parent,expires_at:$expires}}')"
recovery="$(neon -X POST -H 'Content-Type: application/json' --data "$body" "$project/branches" | jq -er '.branch.id')"
[[ "$recovery" =~ ^br-[a-z0-9-]+$ && "$recovery" != "$staging" ]] || fail 'Invalid recovery branch'
printf 'Recovery branch: %s (requested expiry %s)\n' "$recovery" "$expiry" >> "$GITHUB_STEP_SUMMARY"
for i in {1..30}; do
  if neon "$project/branches/$recovery" | jq -e --arg parent "$staging" '.branch.parent_id == $parent and .branch.current_state == "ready" and (.branch.expires_at != null) and (.branch.parent_lsn != null)' >/dev/null; then break; fi
  sleep 5
done
neon "$project/branches/$recovery" | jq -e --arg parent "$staging" '.branch.parent_id == $parent and .branch.current_state == "ready" and (.branch.expires_at != null) and (.branch.parent_lsn != null)' >/dev/null || fail 'Recovery checkpoint unavailable'
# Require recovery schema parity from Neon; do not infer data/ACL parity from branch existence.
diff="$(neon "$project/branches/$recovery/compare_schema?base_branch_id=$staging&db_name=snapycall_pilot" | jq -er 'if has("diff") then (.diff // "") else error("missing diff") end')"
[[ -z "$diff" ]] || fail 'Recovery schema differs'
# This first version deliberately stops before migration until independent recovery
# data/role/ACL parity is implemented. Do not remove the guard to force a release.
fail 'Recovery data/role/ACL parity verification not yet implemented; controlled release blocked'
