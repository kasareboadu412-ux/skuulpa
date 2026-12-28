-- ============================================
-- 00007 — Trusted roles + teacher foreign keys
-- ============================================
--
-- 1. Roles and school ids move to app_metadata.
--    user_metadata is writable by the signed-in user themselves
--    (supabase.auth.updateUser({ data })), so a parent could set
--    { role: "proprietor", school_id: <any school> } and RLS would trust it.
--    app_metadata can only be written with the service-role key.
--
-- 2. homework / behavior_logs / schemes_of_work / assessments / lesson_notes
--    have a teacher_id column but no foreign key, so PostgREST embeds such as
--    `teacher:teachers(*)` (used by the homework, behaviour and lesson-note
--    screens and the parent portal) fail with "could not find a relationship".
--
-- Safe to run more than once.

-- ── 1a. Backfill app_metadata from user_metadata for existing accounts ──
update auth.users u
set raw_app_meta_data =
  coalesce(u.raw_app_meta_data, '{}'::jsonb)
  || jsonb_strip_nulls(jsonb_build_object(
       'role', u.raw_user_meta_data ->> 'role',
       'school_id', coalesce(
         t.school_id::text,
         u.raw_user_meta_data ->> 'school_id'
       )
     ))
from (
  select distinct on (user_id) user_id, school_id
  from teachers
  where user_id is not null
  order by user_id, created_at
) t
where t.user_id = u.id
  and (u.raw_app_meta_data ->> 'role') is null;

-- Parents (no teachers row): role only.
update auth.users u
set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb)
  || jsonb_build_object('role', 'parent')
where (u.raw_user_meta_data ->> 'role') = 'parent'
  and (u.raw_app_meta_data ->> 'role') is null
  and (u.email like 'parent\_%@skuulr.parent' or u.email like 'parent\_%@skooly.parent');

-- ── 1b. RLS helpers read app_metadata only ──
create or replace function auth_school_id()
returns uuid
language sql
stable
as $$
  select nullif(auth.jwt() -> 'app_metadata' ->> 'school_id', '')::uuid
$$;

create or replace function auth_role()
returns text
language sql
stable
as $$
  select coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '')
$$;

-- ── 2. teacher_id foreign keys (only where none exists yet) ──
-- NOT VALID: existing rows are not re-checked (older lesson notes stored the
-- auth user id), but PostgREST can now resolve the relationship and new rows
-- must reference a real teacher.
do $$
declare
  tbl text;
begin
  foreach tbl in array array['homework', 'behavior_logs', 'schemes_of_work', 'assessments', 'lesson_notes']
  loop
    if not exists (
      select 1
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any (c.conkey)
      where c.contype = 'f'
        and c.conrelid = tbl::regclass
        and c.confrelid = 'teachers'::regclass
        and a.attname = 'teacher_id'
    ) then
      execute format(
        'alter table %I add constraint %I foreign key (teacher_id) references teachers(id) on delete set null not valid',
        tbl, tbl || '_teacher_id_fkey'
      );
    end if;
  end loop;
end $$;

-- Tell PostgREST to pick up the new relationships.
notify pgrst, 'reload schema';
