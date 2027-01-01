-- ============================================
-- 00013 — School records
-- ============================================
--
-- Run BEFORE the matching code is deployed (the code needs it, and older code
-- keeps working with it). Safe to run more than once.
--
-- Where existing rows would break a new rule, the rule is skipped with a
-- WARNING saying what to clean up. Then run this file again.

-- ── Admission numbers ──
-- Unique inside a school, not across every school on the platform.
create unique index if not exists students_school_admission_number_uniq
  on students (school_id, admission_number);
alter table students drop constraint if exists students_admission_number_key;

-- The next number is handed out by the database. The update locks the school's
-- row, so two pupils saved at the same moment get different numbers.
alter table schools add column if not exists admission_seq integer not null default 0;

create or replace function next_admission_number(p_school uuid) returns text
language plpgsql set search_path = public, pg_temp as $$
declare
  v_seq integer;
  v_code text;
  v_number text;
begin
  loop
    update schools
      set admission_seq = 1 + case when admission_seq = 0
        then (select count(*)::int from students where school_id = p_school)
        else admission_seq end
      where id = p_school
      returning admission_seq, upper(coalesce(nullif(short_code, ''), 'STU')) into v_seq, v_code;
    if not found then raise exception 'School not found'; end if;
    v_number := v_code || '-' || to_char(now(), 'YYYY') || '-' || lpad(v_seq::text, greatest(4, length(v_seq::text)), '0');
    if not exists (select 1 from students where school_id = p_school and admission_number = v_number) then
      return v_number;
    end if;
  end loop;
end $$;

-- ── Current term: all of it changes, or none ──
create or replace function set_current_term(p_school uuid, p_term uuid) returns void
language plpgsql set search_path = public, pg_temp as $$
declare v_year uuid;
begin
  perform 1 from schools where id = p_school for update;
  select t.academic_year_id into v_year
    from terms t join academic_years y on y.id = t.academic_year_id
    where t.id = p_term and y.school_id = p_school;
  if v_year is null then raise exception 'Term not found'; end if;
  update terms t set is_current = (t.id = p_term)
    from academic_years y where y.id = t.academic_year_id and y.school_id = p_school;
  update academic_years set is_current = (id = v_year) where school_id = p_school;
end $$;

-- ── Bus and meals: no child on the same one twice at a time ──
create extension if not exists btree_gist with schema extensions;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'bus_subscriptions_no_overlap') then
    begin
      alter table bus_subscriptions add constraint bus_subscriptions_no_overlap
        exclude using gist (student_id with =, bus_route_id with =, daterange(start_date, end_date, '[]') with &&)
        where (is_active);
    exception when others then
      raise warning '00013: some children are on the same bus route twice; rule NOT added (%)', sqlerrm;
    end;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'feeding_subscriptions_no_overlap') then
    begin
      alter table feeding_subscriptions add constraint feeding_subscriptions_no_overlap
        exclude using gist (student_id with =, feeding_plan_id with =, daterange(start_date, end_date, '[]') with &&)
        where (is_active);
    exception when others then
      raise warning '00013: some children are on the same feeding plan twice; rule NOT added (%)', sqlerrm;
    end;
  end if;
end $$;

-- ── Money and marks are not swept away by deleting something else ──
-- Deleting a pupil used to delete their payments, and deleting a class its marks.
alter table fee_payments drop constraint if exists fee_payments_student_id_fkey;
alter table fee_payments add constraint fee_payments_student_id_fkey
  foreign key (student_id) references students(id);
alter table assessments drop constraint if exists assessments_class_id_fkey;
alter table assessments add constraint assessments_class_id_fkey
  foreign key (class_id) references classes(id);

-- Removing a whole school is still possible, but only on purpose, through this.
create or replace function delete_school(p_school uuid) returns void
language plpgsql set search_path = public, pg_temp as $$
declare
  v_students uuid[] := array(select id from students where school_id = p_school);
  v_classes uuid[] := array(select id from classes where school_id = p_school);
  v_teachers uuid[] := array(select id from teachers where school_id = p_school);
begin
  delete from fee_payments where student_id = any(v_students);
  delete from absence_notifications where student_id = any(v_students) or class_id = any(v_classes);
  delete from attendance_records where student_id = any(v_students) or class_id = any(v_classes);
  delete from transfers where student_id = any(v_students) or from_school_id = p_school or to_school_id = p_school;
  delete from enrollment_sources where school_id = p_school;
  delete from dropoff_logs where school_id = p_school;
  delete from admission_applications where school_id = p_school;
  delete from students where school_id = p_school;
  delete from sibling_groups where school_id = p_school;
  delete from homework where class_id = any(v_classes);
  delete from assessments where class_id = any(v_classes);
  delete from schemes_of_work where class_id = any(v_classes);
  delete from teacher_subject_assignments where class_id = any(v_classes) or teacher_id = any(v_teachers);
  delete from teacher_performance where teacher_id = any(v_teachers);
  delete from fee_structures where school_id = p_school;
  delete from classes where school_id = p_school;
  delete from invoices where school_id = p_school;
  delete from schools where id = p_school;
end $$;

revoke execute on function next_admission_number(uuid), set_current_term(uuid, uuid), delete_school(uuid) from public, anon, authenticated;
grant execute on function next_admission_number(uuid), set_current_term(uuid, uuid), delete_school(uuid) to service_role;

notify pgrst, 'reload schema';
