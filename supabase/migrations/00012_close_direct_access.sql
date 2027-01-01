-- ============================================
-- 00012 — Close direct database access
-- ============================================
--
-- RUN THIS ONLY AFTER the matching code is deployed. Older code reads tables
-- with the visitor's own key and would stop working.
--
-- 00005 turned row level security OFF for 16 tables. The anon key is public
-- (it ships in the browser), so anyone could read and change pupils, staff,
-- marks and payments in every school straight through the REST API, without
-- signing in and without going through the app's checks.
--
-- Nothing in the browser queries tables: every read and write goes through the
-- app's own API routes, which check role and school and then use the
-- service-role key. So the public keys need no table access at all.
--
-- Safe to run more than once.

do $$
declare
  t record;
  p record;
begin
  for t in
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p')
      and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
  loop
    execute format('alter table public.%I enable row level security', t.relname);
    for p in select policyname from pg_policies where schemaname = 'public' and tablename = t.relname loop
      execute format('drop policy %I on public.%I', p.policyname, t.relname);
    end loop;
  end loop;
end $$;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- Tables added later start closed too.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

-- The old policy helpers are no longer used; some run as the owner, so they
-- must not be callable from outside.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and (p.proname in ('auth_school_id', 'auth_role') or p.proname like 'is\_staff%' or p.proname like 'is\_parent%')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;
