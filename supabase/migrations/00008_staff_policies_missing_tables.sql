-- ════════════════════════════════════════════════════════════════════════════
-- 00008 — staff RLS policies for tables that had RLS enabled but no policy
--
-- With RLS on and no policy, every read through the signed-in user's session
-- returns nothing and every write is refused. That silently broke: schemes of
-- work, lesson notes, teacher subject assignments, bus stops, homework "seen"
-- tracking, SMS broadcast history, enrollment reports and sibling groups.
--
-- Each policy lets staff of the owning school do everything with the row,
-- matching the existing pattern (e.g. classes_staff, homework_staff).
-- Idempotent: every policy is dropped first if it exists.
-- ════════════════════════════════════════════════════════════════════════════

-- School-scoped tables with their own school_id
drop policy if exists sibling_groups_staff on sibling_groups;
create policy sibling_groups_staff on sibling_groups
  for all using (is_staff_for_school(school_id)) with check (is_staff_for_school(school_id));

drop policy if exists whatsapp_broadcasts_staff on whatsapp_broadcasts;
create policy whatsapp_broadcasts_staff on whatsapp_broadcasts
  for all using (is_staff_for_school(school_id)) with check (is_staff_for_school(school_id));

drop policy if exists enrollment_sources_staff on enrollment_sources;
create policy enrollment_sources_staff on enrollment_sources
  for all using (is_staff_for_school(school_id)) with check (is_staff_for_school(school_id));

drop policy if exists dropoff_logs_staff on dropoff_logs;
create policy dropoff_logs_staff on dropoff_logs
  for all using (is_staff_for_school(school_id)) with check (is_staff_for_school(school_id));

-- Through a class
drop policy if exists schemes_of_work_staff on schemes_of_work;
create policy schemes_of_work_staff on schemes_of_work
  for all
  using (exists (select 1 from classes c where c.id = schemes_of_work.class_id and is_staff_for_school(c.school_id)))
  with check (exists (select 1 from classes c where c.id = schemes_of_work.class_id and is_staff_for_school(c.school_id)));

drop policy if exists teacher_subject_assignments_staff on teacher_subject_assignments;
create policy teacher_subject_assignments_staff on teacher_subject_assignments
  for all
  using (exists (select 1 from classes c where c.id = teacher_subject_assignments.class_id and is_staff_for_school(c.school_id)))
  with check (exists (select 1 from classes c where c.id = teacher_subject_assignments.class_id and is_staff_for_school(c.school_id)));

-- Through a scheme of work → class
drop policy if exists lesson_notes_staff on lesson_notes;
create policy lesson_notes_staff on lesson_notes
  for all
  using (exists (
    select 1 from schemes_of_work s join classes c on c.id = s.class_id
    where s.id = lesson_notes.scheme_of_work_id and is_staff_for_school(c.school_id)))
  with check (exists (
    select 1 from schemes_of_work s join classes c on c.id = s.class_id
    where s.id = lesson_notes.scheme_of_work_id and is_staff_for_school(c.school_id)));

-- Through a bus route
drop policy if exists bus_stops_staff on bus_stops;
create policy bus_stops_staff on bus_stops
  for all
  using (exists (select 1 from bus_routes r where r.id = bus_stops.bus_route_id and is_staff_for_school(r.school_id)))
  with check (exists (select 1 from bus_routes r where r.id = bus_stops.bus_route_id and is_staff_for_school(r.school_id)));

-- Through homework → class (staff read who has seen homework)
drop policy if exists homework_views_staff on homework_views;
create policy homework_views_staff on homework_views
  for all
  using (exists (
    select 1 from homework h join classes c on c.id = h.class_id
    where h.id = homework_views.homework_id and is_staff_for_school(c.school_id)))
  with check (exists (
    select 1 from homework h join classes c on c.id = h.class_id
    where h.id = homework_views.homework_id and is_staff_for_school(c.school_id)));

-- Through a sibling group
drop policy if exists sibling_group_members_staff on sibling_group_members;
create policy sibling_group_members_staff on sibling_group_members
  for all
  using (exists (select 1 from sibling_groups g where g.id = sibling_group_members.sibling_group_id and is_staff_for_school(g.school_id)))
  with check (exists (select 1 from sibling_groups g where g.id = sibling_group_members.sibling_group_id and is_staff_for_school(g.school_id)));

-- Through a teacher
drop policy if exists teacher_documents_staff on teacher_documents;
create policy teacher_documents_staff on teacher_documents
  for all
  using (exists (select 1 from teachers t where t.id = teacher_documents.teacher_id and is_staff_for_school(t.school_id)))
  with check (exists (select 1 from teachers t where t.id = teacher_documents.teacher_id and is_staff_for_school(t.school_id)));

drop policy if exists teacher_performance_staff on teacher_performance;
create policy teacher_performance_staff on teacher_performance
  for all
  using (exists (select 1 from teachers t where t.id = teacher_performance.teacher_id and is_staff_for_school(t.school_id)))
  with check (exists (select 1 from teachers t where t.id = teacher_performance.teacher_id and is_staff_for_school(t.school_id)));

-- Transfers: visible to staff of either school
drop policy if exists transfers_staff on transfers;
create policy transfers_staff on transfers
  for all
  using (is_staff_for_school(from_school_id) or is_staff_for_school(to_school_id))
  with check (is_staff_for_school(from_school_id) or is_staff_for_school(to_school_id));

-- The teacher portal sends a short title with each behaviour note, but the
-- column never existed, so every note failed to save.
alter table behavior_logs add column if not exists title text;

notify pgrst, 'reload schema';
