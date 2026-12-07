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
  local url="$1" out="$2" query_file="$3"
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
