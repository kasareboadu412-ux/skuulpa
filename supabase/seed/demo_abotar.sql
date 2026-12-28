-- ============================================================================
-- Skuulr DEMO SCHOOL: Abotar Educational Complex
--
-- Paste the whole file into Supabase → SQL Editor and press Run.
--
-- • If a school whose name starts with "Abotar Educ" exists, it is REUSED and
--   EVERYTHING IN IT IS WIPED and rebuilt (students, staff, fees, payments,
--   attendance, scores …). Its owner (proprietor) account is kept.
--   Otherwise a new school is created.
-- • Safe to run again at any time: it rebuilds the demo from scratch.
-- • The school year is 2026/2027 (1st Term 8 Sep – 18 Dec, 2nd Term 12 Jan –
--   9 Apr, 3rd Term 4 May – 30 Jul). Everything is filled in up to the day you
--   run it: finished terms have report cards; the current term has attendance,
--   tests, payments and payroll up to today. Run it again on the morning of a
--   demo and the dashboard shows today's attendance and recent payments.
--   Today's register for Class 4 and JHS 2 is left for the teachers to take
--   live, and the two demo teachers have not clocked in yet.
-- • Do NOT add an SMS (Arkesel) key to this school: the parent phone numbers
--   are made up and could belong to real people.
--
-- Logins (password for all staff: Abotar@2026)
--   Admin (owner view) .. admin@abotar.demo
--   Teacher, Class 4 .... gifty.asamoah@abotar.demo
--   Teacher, JHS Maths .. kwabena.owusu@abotar.demo
--   Accountant .......... accounts@abotar.demo
--   Parent .............. printed at the end of the run (phone + PIN)
-- ============================================================================

set client_min_messages = warning;
begin;

-- ─── Helpers (temporary, vanish when the session ends) ──────────────────────

create or replace function pg_temp.rnorm(mu numeric, sd numeric) returns numeric
language sql volatile as $$
  select (mu + sd * sqrt(-2 * ln(greatest(random(), 1e-9))) * cos(2 * pi() * random()))::numeric
$$;

create or replace function pg_temp.pick(arr text[]) returns text
language sql volatile as $$ select arr[1 + floor(random() * array_length(arr, 1))::int] $$;

create or replace function pg_temp.clamp(x numeric, lo numeric, hi numeric) returns numeric
language sql immutable as $$ select least(hi, greatest(lo, x)) $$;

-- The day the demo is filled up to (today, unless demo.today is set for a test).
create or replace function pg_temp.today() returns date
language sql stable as $$ select coalesce(nullif(current_setting('demo.today', true), '')::date, current_date) $$;

-- School days (weekdays, minus public holidays and mid-term breaks).
create or replace function pg_temp.school_days(d1 date, d2 date) returns setof date
language sql stable as $$
  select d::date from generate_series(d1, d2, interval '1 day') d
  where extract(isodow from d) < 6
    and d::date not in ('2026-09-21', '2026-10-22', '2026-10-23', '2026-12-04',
                        '2027-02-18', '2027-02-19', '2027-03-08', '2027-03-26', '2027-03-29',
                        '2027-06-17', '2027-06-18')
$$;

-- Create (or replace) a password login.
create or replace function pg_temp.mk_user(p_email text, p_pw text, p_app jsonb, p_meta jsonb) returns uuid
language plpgsql as $$
declare v uuid := gen_random_uuid();
begin
  delete from auth.users where lower(email) = lower(p_email);
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                          confirmation_token, recovery_token, email_change_token_new, email_change,
                          phone_change, email_change_token_current, reauthentication_token)
  values ('00000000-0000-0000-0000-000000000000', v, 'authenticated', 'authenticated', lower(p_email),
          extensions.crypt(p_pw, extensions.gen_salt('bf')), now(),
          jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email')) || p_app,
          p_meta || jsonb_build_object('email_verified', true), now(), now(), '', '', '', '', '', '', '');
  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at, last_sign_in_at)
  values (v::text, v, jsonb_build_object('sub', v::text, 'email', lower(p_email), 'email_verified', true, 'phone_verified', false),
          'email', now(), now(), now());
  return v;
end $$;

-- Ghana PAYE on monthly chargeable income (same as the app's calculatePAYE).
create or replace function pg_temp.paye(income numeric, bands jsonb) returns numeric
language plpgsql immutable as $$
declare tax numeric := 0; remaining numeric := income; b jsonb; taxable numeric;
begin
  for b in select * from jsonb_array_elements(bands) loop
    exit when remaining <= 0;
    taxable := case when b->'width' is null or b->>'width' is null then remaining
                    else least(remaining, (b->>'width')::numeric) end;
    tax := tax + taxable * (b->>'rate')::numeric;
    remaining := remaining - taxable;
  end loop;
  return round(tax, 2);
end $$;

create or replace function pg_temp.pct(f numeric) returns text
language sql immutable as $$ select rtrim(rtrim((round(f * 1000) / 10)::text, '0'), '.') || '%' $$;

-- A payslip, shaped like the app's computePayslip().
create or replace function pg_temp.payslip(c jsonb, period text, rates jsonb) returns jsonb
language plpgsql immutable as $$
declare
  basic numeric := (c->>'basic_salary')::numeric;
  tr numeric := (c->>'transport_allowance')::numeric;
  ho numeric := (c->>'housing_allowance')::numeric;
  me numeric := (c->>'medical_allowance')::numeric;
  re numeric := (c->>'responsibility_allowance')::numeric;
  ot numeric := (c->>'other_allowance')::numeric;
  allow numeric; gross numeric; ssnit_e numeric; charge numeric; tax numeric;
  cust jsonb := '[]'; cust_total numeric := 0; d jsonb; amt numeric;
  ded numeric; net numeric; ssnit_r numeric; employer numeric; lines jsonb;
  er numeric := (rates->>'ssnit_employee_rate')::numeric;
  rr numeric := (rates->>'ssnit_employer_rate')::numeric;
begin
  allow := tr + ho + me + re + ot;
  gross := basic + allow;
  ssnit_e := round(basic * er, 2);
  charge := greatest(0, gross - ssnit_e);
  tax := pg_temp.paye(charge, rates->'paye_bands');
  for d in select * from jsonb_array_elements(coalesce(c->'custom_deductions', '[]')) loop
    amt := case when d->>'type' = 'fixed' then (d->>'value')::numeric else round(gross * (d->>'value')::numeric / 100, 2) end;
    cust := cust || jsonb_build_array(jsonb_build_object('label', d->>'label', 'amount', amt));
    cust_total := cust_total + amt;
  end loop;
  ded := ssnit_e + tax + cust_total;
  net := round(gross - ded, 2);
  ssnit_r := round(basic * rr, 2);
  employer := round(gross + ssnit_r, 2);
  lines := jsonb_build_array(jsonb_build_object('label', 'Basic Salary', 'amount', basic, 'type', 'earning'));
  if tr > 0 then lines := lines || jsonb_build_array(jsonb_build_object('label', 'Transport Allowance', 'amount', tr, 'type', 'earning')); end if;
  if ho > 0 then lines := lines || jsonb_build_array(jsonb_build_object('label', 'Housing Allowance', 'amount', ho, 'type', 'earning')); end if;
  if me > 0 then lines := lines || jsonb_build_array(jsonb_build_object('label', 'Medical Allowance', 'amount', me, 'type', 'earning')); end if;
  if re > 0 then lines := lines || jsonb_build_array(jsonb_build_object('label', 'Responsibility Allowance', 'amount', re, 'type', 'earning')); end if;
  if ot > 0 then lines := lines || jsonb_build_array(jsonb_build_object('label', 'Other Allowance', 'amount', ot, 'type', 'earning')); end if;
  lines := lines || jsonb_build_array(
    jsonb_build_object('label', 'Gross Pay', 'amount', gross, 'type', 'info'),
    jsonb_build_object('label', 'SSNIT (' || pg_temp.pct(er) || ' of basic)', 'amount', ssnit_e, 'type', 'deduction'),
    jsonb_build_object('label', 'PAYE (income tax on GHS ' || to_char(charge, 'FM999999990.00') || ')', 'amount', tax, 'type', 'deduction'));
  for d in select * from jsonb_array_elements(cust) loop
    lines := lines || jsonb_build_array(jsonb_build_object('label', d->>'label', 'amount', (d->>'amount')::numeric, 'type', 'deduction'));
  end loop;
  lines := lines || jsonb_build_array(
    jsonb_build_object('label', 'Net Pay', 'amount', net, 'type', 'info'),
    jsonb_build_object('label', 'SSNIT Employer (' || pg_temp.pct(rr) || ' — school bears)', 'amount', ssnit_r, 'type', 'employer_cost'),
    jsonb_build_object('label', 'Total Employer Cost', 'amount', employer, 'type', 'employer_cost'));
  return jsonb_build_object(
    'teacher_id', c->>'teacher_id', 'teacher_name', c->>'teacher_name', 'period', period,
    'basic_salary', basic, 'total_allowances', allow, 'gross_pay', gross, 'ssnit_employee', ssnit_e,
    'chargeable_income', charge, 'paye', tax, 'custom_deductions_total', cust_total,
    'total_deductions', ded, 'net_pay', net, 'ssnit_employer', ssnit_r,
    'ssnit_employee_rate', er, 'ssnit_employer_rate', rr, 'total_employer_cost', employer,
    'lines', lines, 'custom_deductions', cust);
end $$;


-- ─── Working tables for this run ────────────────────────────────────────────

select setseed(0.2026);

drop table if exists d_ctx, d_term, d_subj, d_staff, d_class, d_cs, d_fam, d_stu, d_pay;
create temp table d_ctx (k text primary key, v text);
create temp table d_term (n int primary key, id uuid, name text, start_date date, end_date date);
create temp table d_subj (code text primary key, id uuid, name text, is_core boolean);
create temp table d_staff (key text primary key, sort int, id uuid, user_id uuid, first_name text, last_name text,
                           phone text, role text, email text, basic numeric, form_class int);
create temp table d_class (n int primary key, id uuid, name text, tuition numeric);
create temp table d_cs (class_n int, code text, staff_key text, primary key (class_n, code));
create temp table d_fam (f int primary key, surname text, parent_name text, phone text, phone2 text, size int default 0);
create temp table d_stu (n int primary key, id uuid, class_n int, f int, first_name text, last_name text, gender text,
                         dob date, enroll date, ability numeric, absent_p numeric, feeding boolean, bus boolean,
                         younger boolean default false, admission text, payer numeric);

-- ─── 1. School (reuse or create), wipe old contents, settings, plan ─────────

do $$
declare v_school uuid;
begin
  select id into v_school from schools where name ilike 'abotar educ%' order by created_at limit 1;

  -- Demo staff logins from an earlier run.
  delete from auth.users where email like '%@abotar.demo';

  if v_school is not null then
    -- Logins of the school's staff (except the owner) and of its parents.
    delete from auth.users u where u.id in (
        select t.user_id from teachers t where t.school_id = v_school and t.user_id is not null)
      and coalesce(u.raw_app_meta_data->>'role', u.raw_user_meta_data->>'role', '') <> 'proprietor';
    delete from auth.users where id in (select parent_user_id from students where school_id = v_school and parent_user_id is not null);
    delete from auth.users where email in (
      select 'parent_' || regexp_replace(parent_primary_phone, '\D', '', 'g') || '@skuulr.parent' from students where school_id = v_school);

    delete from report_cards where student_id in (select id from students where school_id = v_school);
    delete from assessment_scores where assessment_id in (select a.id from assessments a join classes k on k.id = a.class_id where k.school_id = v_school);
    delete from assessments where class_id in (select id from classes where school_id = v_school);
    delete from homework_views where homework_id in (select h.id from homework h join classes k on k.id = h.class_id where k.school_id = v_school);
    delete from homework where class_id in (select id from classes where school_id = v_school);
    delete from lesson_notes where scheme_of_work_id in (select w.id from schemes_of_work w join classes k on k.id = w.class_id where k.school_id = v_school);
    delete from schemes_of_work where class_id in (select id from classes where school_id = v_school);
    delete from absence_notifications where student_id in (select id from students where school_id = v_school);
    delete from attendance_records where student_id in (select id from students where school_id = v_school);
    delete from behavior_logs where student_id in (select id from students where school_id = v_school);
    delete from daily_feeding_attendance where student_id in (select id from students where school_id = v_school);
    delete from feeding_subscriptions where student_id in (select id from students where school_id = v_school);
    delete from feeding_plans where school_id = v_school;
    delete from bus_subscriptions where student_id in (select id from students where school_id = v_school);
    delete from bus_stops where bus_route_id in (select id from bus_routes where school_id = v_school);
    delete from bus_routes where school_id = v_school;
    delete from receipts where payment_id in (select p.id from fee_payments p join students st on st.id = p.student_id where st.school_id = v_school);
    delete from fee_payments where student_id in (select id from students where school_id = v_school);
    delete from fee_assignments where student_id in (select id from students where school_id = v_school);
    delete from fee_structures where school_id = v_school;
    delete from sibling_group_members where sibling_group_id in (select id from sibling_groups where school_id = v_school);
    delete from sibling_groups where school_id = v_school;
    delete from transfers where student_id in (select id from students where school_id = v_school);
    delete from dropoff_logs where school_id = v_school;
    delete from enrollment_sources where school_id = v_school;
    delete from admission_applications where school_id = v_school;
    delete from students where school_id = v_school;
    delete from teacher_subject_assignments where teacher_id in (select id from teachers where school_id = v_school);
    delete from teacher_attendance where teacher_id in (select id from teachers where school_id = v_school);
    delete from teacher_documents where teacher_id in (select id from teachers where school_id = v_school);
    delete from teacher_performance where teacher_id in (select id from teachers where school_id = v_school);
    update classes set teacher_id = null where school_id = v_school;
    delete from classes where school_id = v_school;
    -- Staff rows whose login is gone (everyone except the owner).
    delete from teachers where school_id = v_school and (user_id is null or user_id not in (select id from auth.users));
    delete from subjects where school_id = v_school;
    delete from terms where academic_year_id in (select id from academic_years where school_id = v_school);
    delete from academic_years where school_id = v_school;
    delete from expenses where school_id = v_school;
    delete from whatsapp_broadcasts where school_id = v_school;
    update schools set status = 'active', approved_at = coalesce(approved_at, now()), updated_at = now() where id = v_school;
  else
    insert into schools (name, short_code, address, phone, email, subscription_plan, status, approved_at, settings)
    values ('Abotar Educational Complex',
            case when exists (select 1 from schools where short_code = 'AEC') then null else 'AEC' end,
            'P.O. Box 214, Abotar', '0240000100', 'info@abotar.demo', 'enterprise', 'active', now(), '{}')
    returning id into v_school;
  end if;

  update schools set
    phone = coalesce(phone, '0240000100'),
    address = coalesce(address, 'P.O. Box 214, Abotar'),
    settings = coalesce(settings, '{}'::jsonb)
      - 'gps_lat' - 'gps_lng' - 'gps_radius_m' - 'arkesel_api_key' - 'arkesel_sender_id'
      || jsonb_build_object(
        'currency', 'GHS',
        'ca_weight_pct', 30, 'exam_weight_pct', 70,
        'sibling_discount_pct', 10,
        'prorate_mid_term', true,
        'early_payment_discount_pct', 5,
        'fee_due_days', 30,
        'late_fee_amount', 50,
        'late_fee_dates', '{}'::jsonb,
        'school_start_time', '07:30:00',
        'notification_channel', 'sms')
  where id = v_school;

  delete from school_subscriptions where school_id = v_school;
  insert into school_subscriptions (school_id, plan_id, status, current_period_start, current_period_end, auto_renew)
  select v_school, id, 'active', '2026-09-01', '2030-12-31', true
  from subscription_plans where code in ('enterprise', 'premium')
  order by case code when 'enterprise' then 0 else 1 end limit 1;

  insert into d_ctx values ('school', v_school::text);
end $$;

-- ─── 2. Year, terms, subjects, staff, classes, who teaches what ──────────────

do $$
declare
  v_school uuid := (select v::uuid from d_ctx where k = 'school');
  v_year uuid; v_id uuid; v_uid uuid; r record;
begin
  insert into academic_years (school_id, name, start_date, end_date, is_current)
  values (v_school, '2026/2027', '2026-09-08', '2027-07-30', true) returning id into v_year;
  insert into d_term (n, name, start_date, end_date) values
    (1, '1st Term', '2026-09-08', '2026-12-18'), (2, '2nd Term', '2027-01-12', '2027-04-09'), (3, '3rd Term', '2027-05-04', '2027-07-30');
  -- The current term is the latest one that has started (holidays belong to the term just ended).
  for r in select * from d_term order by n loop
    insert into terms (academic_year_id, name, start_date, end_date, is_current)
    values (v_year, r.name, r.start_date, r.end_date,
            r.n = coalesce((select max(n) from d_term where start_date <= pg_temp.today()), 1))
    returning id into v_id;
    update d_term set id = v_id where n = r.n;
  end loop;
  insert into d_ctx values ('year', v_year::text);

  insert into d_subj (code, name, is_core) values
    ('ENG','English Language',true), ('MATH','Mathematics',true), ('SCI','Science',true),
    ('ISC','Integrated Science',true), ('SOC','Social Studies',true), ('OWOP','Our World Our People',false),
    ('RME','Religious & Moral Education',false), ('CA','Creative Arts',false), ('CAD','Creative Arts & Design',false),
    ('GHL','Ghanaian Language (Twi)',false), ('FRE','French',false), ('COMP','Computing',false),
    ('CTECH','Career Technology',false);
  for r in select * from d_subj loop
    insert into subjects (school_id, name, code, is_core) values (v_school, r.name, r.code, r.is_core) returning id into v_id;
    update d_subj set id = v_id where code = r.code;
  end loop;

  insert into d_staff (key, sort, first_name, last_name, phone, role, email, basic, form_class) values
    ('admin', 1,  'Comfort',  'Adjei',       '0240000101', 'proprietor', 'admin@abotar.demo',         null, null),
    ('acct',  2,  'Samuel',   'Tetteh',      '0240000102', 'accountant', 'accounts@abotar.demo',      2600, null),
    ('c1',    3,  'Agnes',    'Owusu-Ansah', '0240000111', 'teacher',    null,                         2200, 1),
    ('c2',    4,  'Doris',    'Kumi',        '0240000112', 'teacher',    null,                         2200, 2),
    ('c3',    5,  'Francis',  'Ofori',       '0240000113', 'teacher',    null,                         2300, 3),
    ('c4',    6,  'Gifty',    'Asamoah',     '0240000114', 'teacher',    'gifty.asamoah@abotar.demo', 2400, 4),
    ('c5',    7,  'Patrick',  'Darko',       '0240000115', 'teacher',    null,                         2400, 5),
    ('c6',    8,  'Esther',   'Frimpong',    '0240000116', 'teacher',    null,                         2500, 6),
    ('eng',   9,  'Joseph',   'Quansah',     '0240000121', 'teacher',    null,                         3000, 7),
    ('math',  10, 'Kwabena',  'Owusu',       '0240000122', 'teacher',    'kwabena.owusu@abotar.demo', 3100, 8),
    ('sci',   11, 'Vida',     'Agyeman',     '0240000123', 'teacher',    null,                         3100, 9),
    ('soc',   12, 'Isaac',    'Antwi',       '0240000124', 'teacher',    null,                         2900, null),
    ('comp',  13, 'Prince',   'Lartey',      '0240000125', 'teacher',    null,                         2900, null),
    ('fre',   14, 'Matilda',  'Mends',       '0240000126', 'teacher',    null,                         2800, null),
    ('ctech', 15, 'Godwin',   'Kpodo',       '0240000127', 'teacher',    null,                         2700, null),
    ('rme',   16, 'Abena',    'Sarpong',     '0240000128', 'teacher',    null,                         2700, null);

  for r in select * from d_staff order by sort loop
    v_uid := null;
    if r.email is not null then
      v_uid := pg_temp.mk_user(r.email, 'Abotar@2026',
        jsonb_build_object('role', r.role, 'school_id', v_school),
        jsonb_build_object('role', r.role, 'school_id', v_school, 'name', r.first_name || ' ' || r.last_name));
    end if;
    insert into teachers (school_id, user_id, first_name, last_name, phone, email, employee_id, status, contract_start, clock_in_method, created_at)
    values (v_school, v_uid, r.first_name, r.last_name, r.phone, r.email, 'AEC-T' || lpad(r.sort::text, 3, '0'), 'active',
            date '2019-09-01' + (r.sort * 97) % 1500, 'gps', now() - interval '400 days' + r.sort * interval '1 minute')
    returning id into v_id;
    update d_staff set id = v_id, user_id = v_uid where key = r.key;
  end loop;

  insert into d_class (n, name, tuition) values
    (1,'Class 1',950), (2,'Class 2',950), (3,'Class 3',950), (4,'Class 4',1100), (5,'Class 5',1100),
    (6,'Class 6',1100), (7,'JHS 1',1300), (8,'JHS 2',1300), (9,'JHS 3',1300);
  for r in select * from d_class order by n loop
    insert into classes (school_id, name, academic_year_id, teacher_id, sort_order)
    values (v_school, r.name, v_year, (select id from d_staff where form_class = r.n), r.n)
    returning id into v_id;
    update d_class set id = v_id where n = r.n;
  end loop;

  -- Primary: the class teacher teaches everything except French and Computing (Class 4-6).
  insert into d_cs
    select k.n, c.code, 'c' || k.n
    from d_class k cross join unnest(array['ENG','MATH','SCI','OWOP','RME','CA','GHL']) c(code) where k.n <= 6;
  insert into d_cs
    select k.n, c.code, case c.code when 'FRE' then 'fre' else 'comp' end
    from d_class k cross join unnest(array['FRE','COMP']) c(code) where k.n between 4 and 6;
  -- JHS: subject specialists.
  insert into d_cs
    select k.n, x.code, x.staff
    from d_class k cross join (values ('ENG','eng'),('MATH','math'),('ISC','sci'),('SOC','soc'),('RME','rme'),
                                      ('CAD','ctech'),('GHL','rme'),('FRE','fre'),('COMP','comp'),('CTECH','ctech')) x(code, staff)
    where k.n >= 7;

  insert into teacher_subject_assignments (teacher_id, class_id, subject_id, periods_per_week)
  select st.id, k.id, sj.id,
         case when cs.code in ('ENG','MATH') then 6 when cs.code in ('SCI','ISC','SOC') then 4 else 2 end
  from d_cs cs join d_staff st on st.key = cs.staff_key join d_class k on k.n = cs.class_n join d_subj sj on sj.code = cs.code;
end $$;

-- ─── 3. Families and ~300 students (siblings share a parent phone) ───────────

do $$
declare
  v_school uuid := (select v::uuid from d_ctx where k = 'school');
  boys text[] := array['Emmanuel','Daniel','Michael','Samuel','Prince','Richard','Gideon','Joshua','Bernard','Isaac','Benjamin','Godfred','Felix','Eric','Jeffrey','Ebenezer','Nathaniel','Caleb','Jonathan','Elijah','Kelvin','Desmond','Philip','Raymond','Selorm','Elikem','Nana Yaw','Nii Armah','Fuseini','Abdul-Rahman'];
  girls text[] := array['Grace','Mercy','Priscilla','Gifty','Abigail','Esther','Linda','Vida','Patience','Comfort','Joyce','Naa Adjeley','Dzifa','Elorm','Sandra','Bridget','Rita','Deborah','Hannah','Rebecca','Princess','Nana Ama','Ruth','Lydia','Josephine','Faustina','Mavis','Sedinam','Ayishetu','Fatimatu'];
  day_boys text[] := array['Kwadwo','Kwabena','Kwaku','Yaw','Kofi','Kwame','Kwesi'];   -- Monday … Sunday
  day_girls text[] := array['Adwoa','Abena','Akua','Yaa','Afua','Ama','Akosua'];
  fathers text[] := array['Kwame','Kofi','Yaw','Kwabena','Emmanuel','Daniel','Samuel','Joseph','Isaac','Francis','Stephen','George','Peter','John','Charles','Robert','Augustine','Alex','Michael','Ibrahim'];
  mothers text[] := array['Akosua','Ama','Abena','Afua','Grace','Mercy','Comfort','Gladys','Juliana','Cynthia','Beatrice','Florence','Margaret','Victoria','Janet','Rose','Lucy','Agnes','Felicia','Hawa'];
  surnames text[] := array['Mensah','Boateng','Asante','Owusu','Osei','Agyeman','Appiah','Addo','Amoah','Antwi','Ofori','Darko','Danquah','Quaye','Tetteh','Lartey','Ansah','Kyei','Frimpong','Opoku','Amponsah','Bonsu','Acheampong','Asamoah','Sarpong','Gyamfi','Adjei','Kumi','Wiredu','Agyei','Badu','Yeboah','Takyi','Annan','Arthur','Quansah','Essien','Mends','Dogbe','Agbeko','Kpodo','Ahiable','Abubakar','Issah','Nyarko','Asiedu','Amankwah','Baah','Oduro','Ampofo'];
  prefixes text[] := array['024','054','055','059','020','050','027','026','057','053'];
  s int; ci int; m int; rr int; fid int; nfam int := 0; fam_of int[] := '{}';
  v_gender text; v_first text; v_dob date; v_enroll date; yr int; sname text; v_id uuid; r record;
begin
  for s in 1..300 loop
    ci := ((s - 1) % 9) + 1; m := (s - 1) / 9; rr := (s - 1) % 9;
    if m % 2 = 0 and m <= 32 and rr between 3 and 5 then
      fid := fam_of[s - 3];                                   -- older brother/sister three classes up
    elsif m % 2 = 1 and m <= 19 and rr in (3, 6) then
      fid := fam_of[s - rr];                                  -- third child of a family
    else
      nfam := nfam + 1; fid := nfam;
      insert into d_fam (f, surname, parent_name, phone, phone2)
      values (fid, pg_temp.pick(surnames), null,
              prefixes[1 + (fid * 3) % 10] || lpad(((fid * 7919 + 1234567) % 9000000 + 1000000)::text, 7, '0'),
              case when random() < 0.4 then prefixes[1 + (fid * 7 + 5) % 10] || lpad(((fid * 6007 + 4321987) % 9000000 + 1000000)::text, 7, '0') end);
    end if;
    fam_of := fam_of || fid;
    update d_fam set size = size + 1 where d_fam.f = fid;

    v_gender := case when random() < 0.5 then 'M' else 'F' end;
    yr := 2020 - (ci - 1);
    v_dob := make_date(yr, 1, 1) + floor(random() * 365)::int;
    if random() < 0.4 then
      v_first := case v_gender when 'M' then day_boys[extract(isodow from v_dob)::int] else day_girls[extract(isodow from v_dob)::int] end;
    else
      v_first := case v_gender when 'M' then pg_temp.pick(boys) else pg_temp.pick(girls) end;
    end if;
    -- Joined in Class 1, or (some only children) a year or two later.
    v_enroll := make_date(2026 - (ci - 1), 9, 8);
    if ci > 1 and random() < 0.15 and not (m % 2 = 0 and m <= 32 and rr between 0 and 5) and not (m % 2 = 1 and m <= 19 and rr in (0, 3, 6)) then
      v_enroll := make_date(2026 - (ci - 1) + 1 + floor(random() * least(ci - 1, 3))::int, 9, 8);
    end if;
    select surname into sname from d_fam where d_fam.f = fid;
    insert into d_stu (n, class_n, f, first_name, last_name, gender, dob, enroll, ability, absent_p, feeding, bus, admission)
    values (s, ci, fid, v_first, sname, v_gender, v_dob, v_enroll,
            pg_temp.clamp(pg_temp.rnorm(63, 13), 30, 97),
            case when random() < 0.85 then 0.015 + random() * 0.035 when random() < 0.8 then 0.08 else 0.18 end,
            random() < case when ci <= 6 then 0.65 else 0.4 end,
            random() < 0.22,
            'AEC-' || extract(year from v_enroll) || '-' || lpad(s::text, 4, '0'));
  end loop;

  update d_fam set parent_name = case when random() < 0.55 then 'Mr. ' || pg_temp.pick(fathers) else 'Mrs. ' || pg_temp.pick(mothers) end || ' ' || surname;
  update d_stu st set younger = exists (select 1 from d_stu o where o.f = st.f and o.class_n > st.class_n);

  for r in select st.*, fa.phone, fa.phone2, k.id as class_id from d_stu st join d_fam fa on fa.f = st.f join d_class k on k.n = st.class_n order by st.n loop
    insert into students (school_id, first_name, last_name, dob, admission_number, class_id, parent_primary_phone,
                          parent_secondary_phone, enrollment_date, status, medical_info, created_at, updated_at)
    values (v_school, r.first_name, r.last_name, r.dob, r.admission, r.class_id, r.phone, r.phone2, r.enroll, 'active',
            case when random() < 0.08 then jsonb_build_object('allergies', pg_temp.pick(array['Peanuts','Penicillin','Dust','Seafood']),
                                                               'blood_group', pg_temp.pick(array['O+','A+','B+','AB+']))
                 else '{}'::jsonb end,
            r.enroll::timestamptz + r.n * interval '1 second', now())
    returning id into v_id;
    update d_stu set id = v_id where n = r.n;
  end loop;

  -- Sibling groups for families with more than one child.
  for r in select * from d_fam where size > 1 loop
    insert into sibling_groups (parent_phone, school_id, name) values (r.phone, v_school, r.surname || ' family') returning id into v_id;
    insert into sibling_group_members (sibling_group_id, student_id) select v_id, id from d_stu where d_stu.f = r.f;
  end loop;

  -- The demo parent: the family with a child in Class 1 and one in Class 4 (Mrs Asamoah's class).
  insert into d_ctx values ('parent_phone', (select phone from d_fam where f = (select f from d_stu where n = 4)));
end $$;


-- ─── 4. Fees, discounts and payments, term by term up to today ──────────────

do $$
declare
  v_school uuid := (select v::uuid from d_ctx where k = 'school');
  v_today date := pg_temp.today();
  v_pta uuid; v_books uuid; v_ict uuid; v_feed uuid; v_bus uuid; v_bece uuid; v_early uuid; v_prev uuid;
  t record; r record; kc record;
  v_due numeric; v_tuition numeric; v_disc numeric; v_target numeric; v_left numeric; v_amt numeric;
  v_n int; i int; u numeric; v_date date; v_deadline date; v_method text; v_when timestamptz; seq int := 0;
  v_dates date[];
begin
  for kc in select * from d_class order by n loop
    insert into fee_structures (school_id, class_id, name, category, amount, frequency, due_date, is_active)
    values (v_school, kc.id, 'Tuition Fee', 'tuition', kc.tuition, 'termly', '2026-10-08', true);
  end loop;
  insert into fee_structures (school_id, class_id, name, category, amount, frequency, due_date, is_active) values
    (v_school, null, 'PTA Levy', 'other', 80, 'termly', '2026-10-08', true) returning id into v_pta;
  insert into fee_structures (school_id, class_id, name, category, amount, frequency, due_date, is_active) values
    (v_school, null, 'Books & Stationery', 'other', 200, 'termly', '2026-10-08', true) returning id into v_books;
  insert into fee_structures (school_id, class_id, name, category, amount, frequency, due_date, is_active) values
    (v_school, null, 'ICT & Library Fee', 'other', 100, 'termly', '2026-10-08', true) returning id into v_ict;
  insert into fee_structures (school_id, class_id, name, category, amount, frequency, due_date, is_active) values
    (v_school, null, 'Feeding Fee', 'feeding', 450, 'termly', '2026-10-08', true) returning id into v_feed;
  insert into fee_structures (school_id, class_id, name, category, amount, frequency, due_date, is_active) values
    (v_school, null, 'School Bus Fee', 'bus', 600, 'termly', '2026-10-08', true) returning id into v_bus;
  insert into fee_structures (school_id, class_id, name, category, amount, frequency, due_date, is_active) values
    (v_school, (select id from d_class where n = 9), 'BECE Registration', 'other', 250, 'custom', '2026-10-08', true) returning id into v_bece;
  insert into fee_structures (school_id, class_id, name, category, amount, frequency, is_active) values
    (v_school, null, 'Early Payment Discount', 'tuition', 0, 'custom', false) returning id into v_early;

  -- How reliably each family pays (stays roughly the same from term to term).
  update d_stu set payer = random();
  update d_stu set payer = 0.3 where n = 1;    -- demo parent's Class 1 child: pays in full, in instalments
  update d_stu set payer = 0.6 where n = 4;    -- and the Class 4 child: part paid

  for t in select * from d_term where start_date <= v_today order by n loop
    v_deadline := t.start_date + 30;           -- fee_due_days

    if v_prev is null then
      insert into fee_assignments (student_id, fee_structure_id, term_id, amount_after_discount, is_opted_in)
      select st.id, fs.id, t.id, case when st.younger then round(fs.amount * 0.9, 2) else fs.amount end, true
      from d_stu st join d_class k on k.n = st.class_n
      join fee_structures fs on fs.school_id = v_school and fs.class_id = k.id and fs.name = 'Tuition Fee';
      insert into fee_assignments (student_id, fee_structure_id, term_id, amount_after_discount, is_opted_in)
      select st.id, x.sid, t.id, x.amt, true from d_stu st
      cross join (values (v_pta, 80::numeric), (v_books, 200), (v_ict, 100)) x(sid, amt);
      insert into fee_assignments (student_id, fee_structure_id, term_id, amount_after_discount, is_opted_in)
      select id, v_feed, t.id, 450, true from d_stu where feeding;
      insert into fee_assignments (student_id, fee_structure_id, term_id, amount_after_discount, is_opted_in)
      select id, v_bus, t.id, 600, true from d_stu where bus;
      insert into fee_assignments (student_id, fee_structure_id, term_id, amount_after_discount, is_opted_in)
      select id, v_bece, t.id, 250, true from d_stu where class_n = 9;
    else
      -- New term: the same fees again (as the app's term switch does), minus one-off charges.
      -- Unpaid balances carry over on each child's running balance.
      insert into fee_assignments (student_id, fee_structure_id, term_id, amount_after_discount, is_opted_in)
      select fa.student_id, fa.fee_structure_id, t.id, fa.amount_after_discount, true
      from fee_assignments fa where fa.term_id = v_prev and fa.fee_structure_id not in (v_early, v_bece);
    end if;
    v_prev := t.id;

    for r in select st.*, (st.first_name || ' ' || st.last_name) as full_name from d_stu st order by n loop
      -- What the family owes now: everything billed so far less everything paid.
      select coalesce(sum(amount_after_discount), 0) into v_due from fee_assignments where student_id = r.id;
      v_due := v_due - (select coalesce(sum(amount_paid), 0) from fee_payments where student_id = r.id and status = 'confirmed');
      select coalesce(sum(fa.amount_after_discount), 0) into v_tuition
        from fee_assignments fa join fee_structures fs on fs.id = fa.fee_structure_id
       where fa.student_id = r.id and fa.term_id = t.id and fs.category = 'tuition';
      continue when v_due <= 0;

      u := pg_temp.clamp(r.payer + pg_temp.rnorm(0, 0.08), 0, 0.999);
      if r.n in (1, 4) then u := r.payer; end if;
      v_target := 0; v_n := 0; v_dates := '{}';
      if u < 0.25 then                                     -- pays everything early, gets 5% off tuition
        v_disc := round(v_tuition * 5) / 100;
        v_target := v_due - v_disc; v_n := 1;
        v_dates := array[t.start_date - 10 + floor(random() * 38)::int];
      elsif u < 0.45 then                                  -- pays in full, last instalment after the deadline
        v_target := v_due; v_n := 2 + floor(random() * 2)::int;
        for i in 1..v_n - 1 loop v_dates := v_dates || (t.start_date - 7 + floor(random() * 35)::int); end loop;
        v_dates := v_dates || (v_deadline + 4 + floor(random() * 56)::int);
      elsif u < 0.78 then                                  -- part paid
        v_target := round(v_due * (0.4 + random() * 0.45) / 10) * 10; v_n := 1 + floor(random() * 3)::int;
        for i in 1..v_n loop v_dates := v_dates || (t.start_date - 7 + floor(random() * (t.end_date - t.start_date))::int); end loop;
      elsif u < 0.92 then                                  -- a little
        v_target := round(v_due * (0.1 + random() * 0.2) / 10) * 10; v_n := 1;
        v_dates := array[t.start_date + floor(random() * (t.end_date - t.start_date))::int];
      end if;

      -- Early payers only get the discount once they have actually paid.
      if u < 0.25 and v_dates[1] <= v_today then
        insert into fee_assignments (student_id, fee_structure_id, term_id, amount_after_discount, is_opted_in)
        values (r.id, v_early, t.id, -v_disc, true);
      end if;

      v_left := v_target;
      for i in 1..v_n loop
        exit when v_left <= 0;
        v_amt := case when i = v_n then v_left else greatest(50, round(v_target / v_n / 10) * 10) end;
        v_amt := least(v_amt, v_left);
        v_left := v_left - v_amt;
        v_date := v_dates[i];
        continue when v_date > v_today;                    -- not paid yet
        v_method := case when random() < 0.45 then 'momomtn' when random() < 0.35 then 'cash'
                         when random() < 0.45 then 'momovc' when random() < 0.5 then 'bank' else 'momo_at' end;
        v_when := v_date + time '09:00' + floor(random() * 480) * interval '1 minute';
        seq := seq + 1;
        insert into fee_payments (student_id, fee_assignment_id, amount_paid, balance_before, payment_method, transaction_id,
                                  momo_reference, receipt_number, payment_date, status, verified_at, notes)
        values (r.id, null, v_amt, 0, v_method,
                case when v_method like 'momo%' then (50000000000 + floor(random() * 9999999999))::bigint::text
                     when v_method = 'bank' then 'GCB' || lpad(floor(random() * 99999999)::text, 8, '0') end,
                case when v_method like 'momo%' then r.full_name end,
                'RCP-' || (extract(epoch from v_when) * 1000)::bigint || '-' || upper(substr(md5(seq::text || '-' || r.n), 1, 6)),
                v_when, 'confirmed', v_when,
                case v_method when 'cash' then 'Paid at the school office' when 'bank' then 'Bank deposit slip' else null end);
      end loop;
    end loop;
  end loop;

  -- MoMo payments parents reported in the app this past week, waiting for the office to confirm.
  insert into fee_payments (student_id, amount_paid, balance_before, payment_method, transaction_id, momo_reference,
                            receipt_number, payment_date, status, notes)
  select st.id, x.amt, 0, 'momomtn', (50000000000 + floor(random() * 9999999999))::bigint::text,
         st.first_name || ' ' || st.last_name,
         'RCP-' || (extract(epoch from w.d) * 1000)::bigint || '-' || upper(substr(md5(st.n::text || 'p'), 1, 6)),
         w.d, 'pending', 'Reported by parent in the app'
  from (values (17, 300, 6), (58, 500, 5), (93, 250, 4), (141, 400, 3), (202, 600, 2), (266, 350, 1)) x(n, amt, ago)
  join d_stu st on st.n = x.n
  cross join lateral (select (v_today - x.ago) + time '08:30' + (x.n % 9) * interval '47 minutes' as d) w;
end $$;

-- ─── 5. Attendance: pupils and staff, every school day up to today ──────────

insert into attendance_records (student_id, class_id, date, status, recorded_by, recorded_at, synced)
select st.id, k.id, d,
       case when x.u < st.absent_p then 'absent'
            when x.u < st.absent_p + 0.04 then 'late'
            when x.u < st.absent_p + 0.045 then 'permission_withdrawn'
            else 'present' end,
       (select user_id from d_staff where form_class = st.class_n),
       d + time '07:50' + floor(random() * 25) * interval '1 minute', true
from d_stu st
join d_class k on k.n = st.class_n
cross join d_term t
cross join lateral pg_temp.school_days(t.start_date, least(t.end_date, pg_temp.today())) d
cross join lateral (select random() + st.n * 0 + extract(doy from d) * 0 as u) x
where t.start_date <= pg_temp.today() and d >= st.enroll
  and not (d = pg_temp.today() and st.class_n in (4, 8));     -- left for the demo teachers to take live

insert into teacher_attendance (teacher_id, date, clock_in_time, clock_out_time, is_present, is_late, late_minutes)
select id, d, t_in, case when d < pg_temp.today() then t_out end, true, t_in > time '07:30',
       case when t_in > time '07:30' then extract(epoch from t_in - time '07:30')::int / 60 else 0 end
from (
  select st.id, st.key, d,
         time '06:50' + (floor(random() * 50) + case when random() < 0.12 then 15 else 0 end) * interval '1 minute' as t_in,
         time '15:00' + floor(random() * 70) * interval '1 minute' as t_out,
         random() as gone
  from d_staff st cross join d_term t
  cross join lateral pg_temp.school_days(t.start_date, least(t.end_date, pg_temp.today())) d
  where st.role <> 'proprietor' and t.start_date <= pg_temp.today()
) x
where gone > 0.025 and not (d = pg_temp.today() and key in ('c4', 'math'));

-- ─── 6. Academics: tests, exams, report cards, homework, schemes, behaviour ─

do $$
declare
  v_today date := pg_temp.today();
  v_name text := (select name from schools where id = (select v::uuid from d_ctx where k = 'school'));
  v_days date[];
begin
  -- Two class tests, a project and the end-of-term exam per class, subject and term.
  -- Upcoming ones (next two weeks) are set but not yet marked.
  create temp table d_asm on commit drop as
  select gen_random_uuid() as id, cs.class_n, cs.code, t.n as term_n, x.name, x.type, x.max_score,
         case x.name when 'Class Test 1' then t.start_date + 24 when 'Class Test 2' then t.start_date + 66
                     when 'Project Work' then t.end_date - 21 else t.end_date - 8 end as d
  from d_cs cs cross join d_term t
  cross join (values ('Class Test 1', 'test', 20), ('Class Test 2', 'test', 20),
                     ('Project Work', 'project', 20), ('End of Term Exam', 'exam', 100)) x(name, type, max_score)
  where t.start_date <= v_today;
  delete from d_asm where d > v_today + 14;

  insert into assessments (id, class_id, subject_id, term_id, teacher_id, name, type, max_score, date)
  select a.id, k.id, sj.id, t.id, st.id, a.name, a.type, a.max_score, a.d
  from d_asm a join d_class k on k.n = a.class_n join d_subj sj on sj.code = a.code join d_term t on t.n = a.term_n
  join d_cs cs on cs.class_n = a.class_n and cs.code = a.code join d_staff st on st.key = cs.staff_key;

  -- Each pupil has a general ability plus a strength or weakness per subject.
  create temp table d_off on commit drop as
  select st.n, cs.code, pg_temp.rnorm(0, 8) as off
  from d_stu st join d_cs cs on cs.class_n = st.class_n;

  insert into assessment_scores (assessment_id, student_id, score)
  select a.id, st.id,
         round(pg_temp.clamp(st.ability + o.off + 1.5 * (a.term_n - 1) + pg_temp.rnorm(0, 6)
                             - case when a.type = 'exam' then 3 else 0 end, 4, 100) / 100 * a.max_score)
  from d_asm a join d_stu st on st.class_n = a.class_n join d_off o on o.n = st.n and o.code = a.code
  where a.d <= v_today;

  -- Report cards for finished terms, worked out the way the app does
  -- (CA 30% / exam 70%, Ghana grade bands, position by average in class).
  create temp table d_rc on commit drop as
  with per as (
    select st.id as student_id, st.class_n, a.term_n, a.code,
           sum(sc.score) filter (where a.type <> 'exam') as ca_score, sum(a.max_score) filter (where a.type <> 'exam') as ca_max,
           sum(sc.score) filter (where a.type = 'exam') as exam_score, sum(a.max_score) filter (where a.type = 'exam') as exam_max
    from d_stu st join d_asm a on a.class_n = st.class_n
    join d_term t on t.n = a.term_n and t.end_date - 2 <= v_today
    join assessment_scores sc on sc.assessment_id = a.id and sc.student_id = st.id
    group by st.id, st.class_n, a.term_n, a.code
  ), pct as (
    select per.*, round(ca_score / ca_max * 100, 2) as ca_pct, round(exam_score / exam_max * 100, 2) as exam_pct from per
  ), fin as (
    select pct.*, round(ca_pct * 0.3 + exam_pct * 0.7, 2) as final_pct from pct
  ), graded as (
    select fin.*, sj.id as subject_id, sj.name as subject_name, sj.is_core,
           case when final_pct >= 80 then 'A' when final_pct >= 70 then 'B' when final_pct >= 60 then 'C'
                when final_pct >= 50 then 'D' when final_pct >= 40 then 'E' else 'F' end as grade,
           case when final_pct >= 80 then 1 when final_pct >= 70 then 2 when final_pct >= 60 then 3
                when final_pct >= 50 then 4 when final_pct >= 40 then 5 else 6 end as grade_point,
           case when final_pct >= 80 then 'Excellent' when final_pct >= 70 then 'Very Good' when final_pct >= 60 then 'Good'
                when final_pct >= 50 then 'Credit' when final_pct >= 40 then 'Pass' else 'Fail' end as remark
    from fin join d_subj sj on sj.code = fin.code
  ), totals as (
    select student_id, class_n, term_n,
           round(avg(final_pct), 2) as average,
           round(sum(ca_score + exam_score), 2) as total_score,
           sum(ca_max + exam_max) as total_max,
           count(*) as subjects_count,
           jsonb_agg(jsonb_build_object(
             'subject_id', subject_id, 'subject_name', subject_name,
             'ca_score', round(ca_score, 2), 'ca_max', ca_max, 'ca_pct', ca_pct,
             'exam_score', round(exam_score, 2), 'exam_max', exam_max, 'exam_pct', exam_pct,
             'final_pct', final_pct, 'grade', grade, 'grade_point', grade_point, 'remark', remark)
             order by is_core desc, subject_name) as subjects
    from graded group by student_id, class_n, term_n
  )
  select tt.*, rank() over (partition by tt.class_n, tt.term_n order by tt.average desc) as position,
         count(*) over (partition by tt.class_n, tt.term_n) as class_size
  from totals tt;

  insert into report_cards (student_id, term_id, generated_at, overall_position, total_score, average_score,
                            teacher_comments, headteacher_remarks, data)
  select rc.student_id, t.id, (t.end_date - 2) + time '15:00', rc.position, rc.total_score, rc.average,
         case when rc.average >= 80 then 'An outstanding term. Keep up the excellent work.'
              when rc.average >= 70 then 'Very good performance. Hardworking and attentive in class.'
              when rc.average >= 60 then 'Good effort this term. Can do even better with more reading.'
              when rc.average >= 50 then 'Fair performance. Needs to put in more effort, especially in Mathematics.'
              else 'Has the ability but must be more serious with class work and homework.' end,
         case when rc.average >= 70 then 'Promising pupil. Well done.' when rc.average >= 50 then 'Can do better.'
              else 'Parents should please follow up on homework at home.' end,
         jsonb_build_object(
           'student', jsonb_build_object('id', st.id, 'name', st.first_name || ' ' || st.last_name, 'admission_number', st.admission),
           'school', jsonb_build_object('name', v_name),
           'term', jsonb_build_object('name', t.name, 'academic_year', '2026/2027'),
           'subjects', rc.subjects,
           'summary', jsonb_build_object(
             'total_score', rc.total_score, 'total_max_possible', rc.total_max, 'average_score', rc.average,
             'subjects_count', rc.subjects_count, 'overall_position', rc.position, 'total_students', rc.class_size,
             'ca_weight', 30, 'exam_weight', 70))
  from d_rc rc join d_stu st on st.id = rc.student_id join d_term t on t.n = rc.term_n;

  -- Homework through each term, plus a holiday assignment at the end of a finished term.
  insert into homework (class_id, subject_id, teacher_id, title, description, due_date, created_at)
  select k.id, sj.id, st.id, x.title, x.descr, h.due, h.created
  from d_cs cs join d_class k on k.n = cs.class_n join d_subj sj on sj.code = cs.code join d_staff st on st.key = cs.staff_key
  cross join d_term t
  join lateral (values
    ('ENG',  'Composition: My best day at school', 'Write at least two paragraphs. Check your spelling and full stops.', 70, 4),
    ('ENG',  'Reading comprehension', 'Read the passage on page 42 and answer questions 1 to 6 in your exercise book.', 87, 5),
    ('ENG',  'Spelling list', 'Learn this week''s 20 spelling words for a test on Friday.', 20, 4),
    ('MATH', 'Fractions worksheet', 'Complete all 15 questions. Show your working.', 75, 5),
    ('MATH', 'Revision exercise for the exam', 'Exercise 7B, questions 1 to 20.', 85, 5),
    ('MATH', 'Times tables practice', 'Practise the 6, 7 and 8 times tables. Quick quiz on Monday.', 25, 4),
    ('SCI',  'Plants and their parts', 'Draw a plant and label the root, stem, leaf and flower.', 78, 4),
    ('ISC',  'Separating mixtures', 'Describe three ways of separating mixtures with an example each.', 78, 4),
    ('SOC',  'Map of Ghana', 'Draw the map of Ghana and show all 16 regions and their capitals.', 81, 6)
  ) x(code, title, descr, day_no, days_given) on x.code = cs.code
  cross join lateral (select t.start_date + x.day_no as due, (t.start_date + x.day_no - x.days_given) + time '13:00' as created) h
  where t.start_date <= v_today and h.created <= v_today + time '13:00'
  union all
  select k.id, sj.id, st.id, x.title || ' (' || t.name || ' holidays)', x.descr,
         coalesce((select start_date from d_term t2 where t2.n = t.n + 1), t.end_date + 35), (t.end_date - 1) + time '12:00'
  from d_cs cs join d_class k on k.n = cs.class_n join d_subj sj on sj.code = cs.code join d_staff st on st.key = cs.staff_key
  cross join d_term t
  join (values ('MATH', 'Holiday assignment', 'Mathematics holiday assignment booklet. Submit on the first day of next term.'),
               ('ENG', 'Holiday reading', 'Read one storybook over the holiday and write a short summary.')) x(code, title, descr) on x.code = cs.code
  where t.end_date - 1 <= v_today;

  insert into homework_views (homework_id, parent_phone, viewed_at)
  select h.id, fa.phone, h.created_at + interval '5 hours'
  from homework h join d_class k on k.id = h.class_id
  join d_stu st on st.class_n = k.n join d_fam fa on fa.f = st.f
  where h.created_at + interval '5 hours' < v_today + 1 and random() < 0.55
  on conflict do nothing;

  -- Schemes of work: 12 weeks for every class, subject and term so far.
  insert into schemes_of_work (class_id, subject_id, term_id, teacher_id, title, week_number, topics_covered, objectives, status, created_at, updated_at)
  select k.id, sj.id, t.id, st.id, 'Week ' || w || ': ' || tp.topic, w, tp.topic,
         'By the end of the week pupils should be able to explain and apply ' || lower(tp.topic) || '.',
         'published', (t.start_date - 7 + w * 7) + time '16:00', (t.start_date - 7 + w * 7) + time '16:00'
  from d_cs cs join d_class k on k.n = cs.class_n join d_subj sj on sj.code = cs.code join d_staff st on st.key = cs.staff_key
  cross join d_term t cross join generate_series(1, 12) w
  left join (values
    ('ENG', 1, array['Parts of speech','Nouns and pronouns','Verbs and tenses','Adjectives','Punctuation','Letter writing','Comprehension skills','Composition writing','Vocabulary building','Direct and indirect speech','Poetry','Revision']),
    ('ENG', 2, array['Reading for meaning','Summary writing','Report writing','Prepositions','Conjunctions','Speech writing','Narrative essays','Debate','Figures of speech','Spelling and dictation','Formal letters','Revision']),
    ('ENG', 3, array['Drama','Listening skills','Adverbs','Phrasal verbs','Article writing','Descriptive essays','Idioms','Story telling','Active and passive voice','Synonyms and antonyms','Book review','Revision']),
    ('MATH', 1, array['Whole numbers','Place value','Addition and subtraction','Multiplication','Division','Fractions','Decimals','Percentages','Measurement','Shapes and space','Data handling','Revision']),
    ('MATH', 2, array['Ratio and proportion','Integers','Algebraic expressions','Linear equations','Angles','Perimeter and area','Volume','Money and simple interest','Time and speed','Probability','Graphs','Revision']),
    ('MATH', 3, array['Sets','Number patterns','Indices','Geometric constructions','Bearings','Circles','Statistics','Mapping','Rates','Investigation','Problem solving','Revision']),
    ('SCI', 1, array['Living and non-living things','Plants','Animals','The human body','Water','Air','Soil','Light','Sound','Heat','Energy','Revision']),
    ('SCI', 2, array['Food and nutrition','Health and disease','Personal hygiene','Electricity','Magnets','Simple machines','Rocks','The solar system','Weather','Materials','Pollution','Revision']),
    ('SCI', 3, array['Reproduction in plants','Life cycles','Habitats','Forces','Motion','Measurement','Mixtures','Conservation','Recycling','Sanitation','Science project','Revision']),
    ('ISC', 1, array['Diversity of matter','Mixtures','Cells','Photosynthesis','Respiration','Forces','Energy','Electricity','Magnetism','Ecosystems','Pollution','Revision']),
    ('ISC', 2, array['Acids and bases','The skeleton','Digestion','Circulation','Heat transfer','Light and lenses','Sound waves','Soil science','Climate change','Crop production','Animal husbandry','Revision']),
    ('ISC', 3, array['Atoms and elements','Chemical reactions','Genetics','Diseases','Waves','Electronics','Motion','Renewable energy','Water treatment','Ecology','BECE practice','Revision']),
    ('SOC', 1, array['Our environment','Population','Our culture','Leadership','Government','Rights and responsibilities','Map reading','Natural resources','Tourism','Ghana''s history','Citizenship','Revision']),
    ('SOC', 2, array['The constitution','Elections','Local government','Agriculture','Industry','Trade','Transport','Communication','Ghana and ECOWAS','Conflict resolution','Peace building','Revision']),
    ('SOC', 3, array['Independence struggle','Chieftaincy','Family systems','Marriage','Adolescence','Work ethic','Savings and investment','Entrepreneurship','Human rights','Globalisation','Project work','Revision']),
    ('OWOP', 1, array['Myself','My family','My school','Our community','Festivals','Occupations','Our environment','Weather','Safety','Good citizenship','Our country Ghana','Revision']),
    ('OWOP', 2, array['Plants around us','Animals around us','Keeping healthy','Food','Water','Clothing','Our homes','Road safety','Respect','Sharing','National symbols','Revision']),
    ('OWOP', 3, array['Leaders in our community','Our chiefs','Market day','Money','Saving','Keeping our town clean','Games we play','Music and dance','Stories','Good manners','Our heroes','Revision'])
  ) tl(code, tn, topics) on tl.code = cs.code and tl.tn = t.n
  cross join lateral (select coalesce(tl.topics[w], sj.name || ': unit ' || ((t.n - 1) * 12 + w)) as topic) tp
  where t.start_date <= v_today;

  insert into lesson_notes (scheme_of_work_id, teacher_id, date, topic, content, created_at)
  select w.id, w.teacher_id, t.start_date - 6 + w.week_number * 7, w.topics_covered,
         'Introduction (10 min): recap of last lesson. Main activity (25 min): guided examples on the board, then group work. ' ||
         'Assessment (10 min): five quick questions. Homework: exercise in the workbook.',
         (t.start_date - 7 + w.week_number * 7) + time '18:00'
  from schemes_of_work w join d_term t on t.id = w.term_id
  where w.teacher_id in (select id from d_staff where key in ('c4', 'math'))
    and w.subject_id in (select id from d_subj where code in ('ENG', 'MATH'))
    and t.start_date - 6 + w.week_number * 7 <= v_today;

  -- Behaviour notes on school days so far: mostly praise, some warnings, a few incidents.
  select array_agg(d order by d) into v_days
  from d_term t cross join lateral pg_temp.school_days(t.start_date + 5, least(t.end_date, v_today)) d
  where t.start_date + 5 <= v_today;

  insert into behavior_logs (student_id, teacher_id, type, title, description, date, shared_with_parent, shared_at, created_at)
  select st.id, (select id from d_staff where form_class = st.class_n), x.type, x.title, x.descr, x.d,
         x.shared, case when x.shared then x.d + time '15:30' end, x.d + time '14:00'
  from (
    select (1 + floor(random() * 300))::int as n, b.type, b.title, b.descr,
           v_days[1 + floor(random() * array_length(v_days, 1))::int] as d,
           random() < 0.75 as shared
    from generate_series(1, greatest(1, coalesce(array_length(v_days, 1), 0) * 2)) g
    cross join lateral (select * from (values
      ('star', 'Helped a classmate', 'Patiently helped a classmate understand a difficult exercise.'),
      ('star', 'Excellent presentation', 'Gave a confident and well-prepared presentation to the class.'),
      ('star', 'Most improved', 'Big improvement in class tests this month. Well done!'),
      ('star', 'Class prefect duties', 'Very responsible in carrying out prefect duties.'),
      ('star', 'Neat exercise books', 'Exercise books are always neat and up to date.'),
      ('warning', 'Homework not submitted', 'Did not submit homework twice this week.'),
      ('warning', 'Late to school', 'Arrived after assembly three times this week.'),
      ('warning', 'Talking in class', 'Kept disturbing others during lessons.'),
      ('incident', 'Fight during break', 'Was involved in a fight during break. Both pupils were counselled.')
    ) v(type, title, descr) offset floor(random() * 9) + g * 0 limit 1) b
  ) x join d_stu st on st.n = x.n
  where x.d is not null;
end $$;

-- ─── 7. Bus, feeding, admissions, announcements, expenses, payroll ──────────

do $$
declare
  v_school uuid := (select v::uuid from d_ctx where k = 'school');
  v_today date := pg_temp.today();
  v_r1 uuid; v_r2 uuid; v_plan uuid; rates jsonb; cfg jsonb; c jsonb; ps jsonb; m date; v_period text;
  v_cur text := (select name from d_term where n = coalesce((select max(n) from d_term where start_date <= pg_temp.today()), 1));
  v_next text := (select name from d_term where n = coalesce((select max(n) from d_term where start_date <= pg_temp.today()), 1) + 1);
begin
  -- Bus routes and the pupils who ride.
  insert into bus_routes (school_id, name, zones, is_active) values (v_school, 'Route A: Town Centre', '["Town Centre","Market"]', true) returning id into v_r1;
  insert into bus_routes (school_id, name, zones, is_active) values (v_school, 'Route B: New Estates', '["Estates","Hospital Road"]', true) returning id into v_r2;
  insert into bus_stops (bus_route_id, name, sort_order) values
    (v_r1, 'Market Square', 1), (v_r1, 'Police Station Junction', 2), (v_r1, 'Methodist Church', 3), (v_r1, 'Lorry Station', 4),
    (v_r2, 'Estates Gate', 1), (v_r2, 'Hospital Road', 2), (v_r2, 'Filling Station', 3), (v_r2, 'Post Office', 4);
  insert into bus_subscriptions (student_id, bus_route_id, stop_id, trip_type, fee_amount, start_date, is_active)
  select st.id, rt.id,
         (select id from bus_stops bs where bs.bus_route_id = rt.id order by sort_order offset (st.n % 4) limit 1),
         case when st.n % 5 = 0 then 'one_way' else 'round_trip' end, 600, '2026-09-08', true
  from d_stu st cross join lateral (select case when st.n % 2 = 0 then v_r1 else v_r2 end as id) rt
  where st.bus;

  -- Feeding: lunch every school day for subscribed pupils who were in school.
  insert into feeding_plans (school_id, name, description, daily_rate, is_active)
  values (v_school, 'School Lunch', 'Hot lunch every school day (rice, banku, jollof, beans …)', 7.50, true) returning id into v_plan;
  insert into feeding_subscriptions (student_id, feeding_plan_id, days_per_week, start_date, is_active)
  select id, v_plan, 5, '2026-09-08', true from d_stu where feeding;
  insert into daily_feeding_attendance (student_id, date, was_fed)
  select ar.student_id, ar.date, true
  from attendance_records ar join d_stu st on st.id = ar.student_id
  where st.feeding and ar.status in ('present', 'late');

  -- Admissions: applications from the last few weeks for next term.
  insert into admission_applications (school_id, child_first_name, child_last_name, dob, parent_first_name, parent_last_name,
                                      parent_phone, applied_class_id, status, application_fee_paid, notes, created_at, updated_at)
  select v_school, x.cf, x.cl, x.dob, x.pf, x.cl, x.ph, (select id from d_class where n = x.cn), x.status, x.paid,
         replace(x.notes, '{next}', coalesce(v_next, 'next term')), w.d, w.d
  from (values
    ('Nana Akua', 'Boakye',  date '2021-03-14', 'Felicia', '0240000301', 1, 'pending',    true,  null, 4),
    ('Kojo',      'Fosu',    date '2021-07-02', 'Kwesi',   '0240000302', 1, 'pending',    true,  null, 9),
    ('Adwoa',     'Nkansah', date '2020-11-21', 'Gladys',  '0240000303', 1, 'accepted',   true,  'Assessment passed. Starts in the {next}.', 26),
    ('Elikem',    'Agbenu',  date '2018-05-09', 'Prosper', '0240000304', 3, 'pending',    false, 'Transfer from another school', 2),
    ('Fatima',    'Alhassan',date '2016-09-30', 'Ibrahim', '0240000305', 5, 'waitlisted', true,  'Class 5 is full; first on the list', 18),
    ('Kwame',     'Ampofo',  date '2013-02-17', 'Joseph',  '0240000306', 7, 'accepted',   true,  'Starts JHS 1 in the {next}', 31),
    ('Esi',       'Mensah',  date '2021-01-05', 'Ruth',    '0240000307', 1, 'pending',    false, null, 1),
    ('Yaw',       'Danso',   date '2015-06-11', 'Charles', '0240000308', 6, 'rejected',   true,  'Did not meet the age requirement', 44)
  ) x(cf, cl, dob, pf, ph, cn, status, paid, notes, ago)
  cross join lateral (select (v_today - x.ago) + time '10:00' + (x.ago % 7) * interval '53 minutes' as d) w;

  -- How new pupils heard about the school.
  insert into enrollment_sources (school_id, student_id, source, referred_by, created_at)
  select v_school, st.id,
         (array['referral','referral','social_media','signpost','walk_in','online_ad'])[1 + floor(random() * 6)::int],
         null, st.enroll
  from d_stu st where st.enroll >= '2025-09-01';

  -- Announcements sent to parents (only those dated up to today).
  insert into whatsapp_broadcasts (school_id, target, message_text, sent_count, failed_count, sent_at, status)
  select v_school, coalesce((select id::text from d_class where name = x.target), x.target), x.msg, x.sent, x.failed, x.d, 'sent'
  from (values
    ('all_parents', 'Dear Parents, welcome to the 2026/2027 school year! School reopens on Tuesday 8th September. We look forward to seeing every child.', 229, 0, timestamptz '2026-09-01 09:00'),
    ('all_parents', 'PTA meeting on Saturday 7th November at 10am in the school hall. Your presence is important.', 229, 0, '2026-10-30 08:00'),
    ('all_parents', 'Reminder: our end-of-year Christmas party is on Thursday 17th December. Pupils may come in party clothes.', 228, 1, '2026-12-11 09:00'),
    ('JHS 3',       'JHS 3 parents: BECE mock exams start on 1st February 2027. Extra classes run every Saturday from 9am.', 33, 0, '2026-12-15 10:00'),
    ('all_parents', 'Report cards for the 1st Term are ready. You can view your child''s results in the Skuulr app under Results.', 229, 0, '2026-12-16 16:00'),
    ('Class 4',     'Class 4 parents: please remember the holiday reading assignment. Thank you. Mrs. Asamoah', 34, 0, '2026-12-17 13:00'),
    ('all_parents', 'Dear Parents, school reopens for the 2nd Term on Tuesday 12th January 2027. Please clear all outstanding fees before reopening. Happy holidays!', 229, 0, '2026-12-18 14:00'),
    ('all_parents', 'Welcome back! 2nd Term fees are now on your child''s account in the app. Pay by MoMo with your child''s name as the reference.', 229, 0, '2027-01-12 07:00'),
    ('all_parents', 'Mid-term break: no school on Thursday 18th and Friday 19th February. Classes resume on Monday 22nd.', 228, 1, '2027-02-12 09:00'),
    ('all_parents', 'Independence Day: pupils will march at the district park on Saturday 6th March. Please send them in school uniform by 7am.', 229, 0, '2027-03-02 09:00'),
    ('all_parents', '2nd Term report cards are ready in the Skuulr app. School reopens for the 3rd Term on Tuesday 4th May.', 229, 0, '2027-04-07 16:00'),
    ('all_parents', 'Welcome back for the 3rd Term! Inter-house sports festival is on Friday 4th June.', 229, 0, '2027-05-04 07:00'),
    ('JHS 3',       'JHS 3 parents: BECE starts on Monday 7th June. Please make sure your child rests well and arrives early.', 33, 0, '2027-05-28 10:00'),
    ('all_parents', '3rd Term report cards and promotions are ready in the Skuulr app. Have a restful long vacation!', 229, 0, '2027-07-28 16:00')
  ) x(target, msg, sent, failed, d)
  where x.d < v_today + 1;

  -- Running costs, month by month up to today.
  insert into expenses (school_id, category, amount, description, date)
  select v_school, x.cat, round(x.amt * (0.9 + random() * 0.2)), x.descr, d
  from generate_series(date '2026-09-01', v_today, interval '1 month') mo
  cross join (values ('utilities', 800::numeric, 'ECG electricity bill', 27), ('utilities', 210, 'Ghana Water bill', 27),
                     ('utilities', 350, 'Internet (monthly)', 4), ('supplies', 250, 'Cleaning materials', 10),
                     ('other', 5700, 'Kitchen provisions (feeding)', 6), ('transport', 1800, 'Bus fuel', 27)) x(cat, amt, descr, day_no)
  cross join lateral (select (mo::date + x.day_no - 1) as d) dd
  where d <= v_today and extract(month from d) not in (8);
  insert into expenses (school_id, category, amount, description, date)
  select v_school, x.cat, x.amt, x.descr, x.d from (values
    ('supplies', 1450::numeric, 'Chalk, markers, registers and exercise books', date '2026-09-04'),
    ('maintenance', 480, 'Ceiling fans for Class 5 and 6', '2026-09-19'),
    ('maintenance', 2400, 'Repairs to JHS block roof', '2026-10-17'),
    ('transport', 900, 'Bus servicing', '2026-10-24'),
    ('other', 1500, 'Inter-schools sports day', '2026-11-06'),
    ('maintenance', 350, 'Plumbing repairs', '2026-11-20'),
    ('supplies', 1200, 'Printing of end-of-term exam papers', '2026-12-03'),
    ('other', 1000, 'Christmas party', '2026-12-17'),
    ('supplies', 1300, 'Exercise books and textbooks for 2nd Term', '2027-01-08'),
    ('maintenance', 650, 'Painting of classrooms', '2027-01-05'),
    ('other', 800, 'Independence Day march: uniforms and refreshments', '2027-03-04'),
    ('supplies', 1200, 'Printing of end-of-term exam papers', '2027-03-26'),
    ('maintenance', 900, 'Borehole pump repair', '2027-05-10'),
    ('other', 2500, 'Inter-house sports festival', '2027-06-04'),
    ('supplies', 1250, 'Printing of end-of-term exam papers', '2027-07-15')
  ) x(cat, amt, descr, d)
  where x.d <= v_today;

  -- Payroll: a profile for every paid staff member, and each month's payroll posted on the 25th.
  select coalesce((select value from platform_settings where key = 'gh_payroll_rates'),
                  '{"ssnit_employee_rate":0.055,"ssnit_employer_rate":0.13,"paye_bands":[{"width":490,"rate":0},{"width":110,"rate":0.05},{"width":130,"rate":0.1},{"width":3166.67,"rate":0.175},{"width":16000,"rate":0.25},{"width":30520,"rate":0.3},{"width":null,"rate":0.35}]}'::jsonb)
    into rates;
  select jsonb_agg(jsonb_build_object(
           'teacher_id', id, 'teacher_name', first_name || ' ' || last_name,
           'basic_salary', basic, 'transport_allowance', case when basic >= 2800 then 300 else 250 end,
           'housing_allowance', case when form_class >= 7 or key = 'acct' then 300 else 0 end,
           'medical_allowance', 100,
           'responsibility_allowance', case when form_class is not null then 150 else 0 end,
           'other_allowance', 0,
           'custom_deductions', case when key in ('c3', 'soc')
             then jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'label', 'Staff Welfare', 'type', 'fixed', 'value', 20),
                                    jsonb_build_object('id', gen_random_uuid(), 'label', 'Staff Loan', 'type', 'fixed', 'value', 250))
             else jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'label', 'Staff Welfare', 'type', 'fixed', 'value', 20)) end)
         order by sort)
    into cfg
  from d_staff where basic is not null;

  update schools set settings = settings || jsonb_build_object('payroll_staff', cfg) where id = v_school;

  for m in select generate_series(date '2026-09-01', v_today, interval '1 month')::date loop
    continue when m + 24 > v_today;
    v_period := trim(to_char(m, 'Month')) || ' ' || to_char(m, 'YYYY');
    for c in select * from jsonb_array_elements(cfg) loop
      ps := pg_temp.payslip(c, v_period, rates);
      insert into expenses (school_id, category, amount, description, date)
      -- Compact JSON with the app's key order (payslip look-ups search for "teacher_id":"…").
      values (v_school, 'salary', (ps->>'net_pay')::numeric,
              regexp_replace(regexp_replace(json_build_object('_payroll', true, 'period', v_period,
                'teacher_id', ps->>'teacher_id', 'teacher_name', ps->>'teacher_name',
                'gross_pay', ps->'gross_pay', 'ssnit_employee', ps->'ssnit_employee', 'paye', ps->'paye',
                'custom_deductions_total', ps->'custom_deductions_total', 'net_pay', ps->'net_pay',
                'ssnit_employer', ps->'ssnit_employer', 'total_employer_cost', ps->'total_employer_cost',
                'payslip', ps)::text, '" ?: ', '":', 'g'), ', "', ',"', 'g'),
              m + 24);
    end loop;
  end loop;

  insert into d_ctx values ('current_term', v_cur);
end $$;

commit;

-- ─── 8. Done: the logins ─────────────────────────────────────────────────────

select x.who as "Login", x.username as "Email or phone", x.secret as "Password or PIN"
from (
  select 1 as o, 'Admin (owner view)' as who, 'admin@abotar.demo' as username, 'Abotar@2026' as secret
  union all select 2, 'Teacher: Mrs Gifty Asamoah, Class 4', 'gifty.asamoah@abotar.demo', 'Abotar@2026'
  union all select 3, 'Teacher: Mr Kwabena Owusu, JHS Maths', 'kwabena.owusu@abotar.demo', 'Abotar@2026'
  union all select 4, 'Accountant: Mr Samuel Tetteh', 'accounts@abotar.demo', 'Abotar@2026'
  union all select 5, 'Parent (Class 1 + Class 4 children)', v, 'PIN ' || right(v, 4) from d_ctx where k = 'parent_phone'
  union all select 6, 'Demo filled up to', to_char(pg_temp.today(), 'DD Mon YYYY'), (select v from d_ctx where k = 'current_term') || ' is current'
) x order by x.o;
