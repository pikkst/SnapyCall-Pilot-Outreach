#!/usr/bin/env bash
set -euo pipefail
: "\${DATABASE_URL:?DATABASE_URL must point to the disposable app-ci PostgreSQL database}"
source scripts/staging-prisma-snapshot.sh
work="$(mktemp -d)"
role="staging_snapshot_probe"
table="__staging_release_snapshot_probe"
cleanup() {
  psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "DROP TABLE IF EXISTS public.$table CASCADE" >/dev/null
  psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "DROP ROLE IF EXISTS $role" >/dev/null
  rm -rf "$work"
}
trap cleanup EXIT

psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$role') THEN
    CREATE ROLE $role NOLOGIN;
  END IF;
END
\$\$;
DROP TABLE IF EXISTS public.$table CASCADE;
CREATE TABLE public.$table (
  id BIGSERIAL PRIMARY KEY,
  payload JSONB NOT NULL
);
INSERT INTO public.$table (payload) VALUES ('{"stage":"baseline"}'::jsonb);
GRANT SELECT ON public.$table TO $role;
SQL

schema_snapshot "$DATABASE_URL" "$work/schema-1"
data_snapshot "$DATABASE_URL" "$work/data-1" "$work/data-1.sql"
acl_snapshot "$DATABASE_URL" "$work/acl-1"
schema_snapshot "$DATABASE_URL" "$work/schema-2"
data_snapshot "$DATABASE_URL" "$work/data-2" "$work/data-2.sql"
acl_snapshot "$DATABASE_URL" "$work/acl-2"
cmp -s "$work/schema-1" "$work/schema-2"
cmp -s "$work/data-1" "$work/data-2"
cmp -s "$work/acl-1" "$work/acl-2"

psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "INSERT INTO public.$table (payload) VALUES ('{\"stage\":\"changed\"}'::jsonb)" >/dev/null
data_snapshot "$DATABASE_URL" "$work/data-3" "$work/data-3.sql"
if cmp -s "$work/data-2" "$work/data-3"; then
  echo "::error::Data snapshot did not detect a row change."
  exit 1
fi

psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "ALTER TABLE public.$table ADD COLUMN marker TEXT" >/dev/null
schema_snapshot "$DATABASE_URL" "$work/schema-3"
if cmp -s "$work/schema-2" "$work/schema-3"; then
  echo "::error::Schema snapshot did not detect a column change."
  exit 1
fi

psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -c "GRANT UPDATE ON public.$table TO $role" >/dev/null
acl_snapshot "$DATABASE_URL" "$work/acl-3"
if cmp -s "$work/acl-2" "$work/acl-3"; then
  echo "::error::ACL snapshot did not detect a privilege change."
  exit 1
fi

echo "Recovery snapshot self-test passed: deterministic schema/data/sequence/ACL snapshots and change detection."
