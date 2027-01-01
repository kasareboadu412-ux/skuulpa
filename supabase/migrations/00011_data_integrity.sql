-- ============================================
-- 00011 — Data integrity
-- ============================================
--
-- Only adds things, so it is safe to run BEFORE the matching code is deployed
-- (and the code needs it: run this one first). Safe to run more than once.
--
-- Where existing rows would break a new unique index, the index is skipped
-- with a WARNING naming the table instead of failing the whole migration.
-- Clean those rows up by hand, then run this file again.

-- ── Payments: one tap = one receipt ──
-- The screen sends a key with each payment it records; repeating the request
-- (double tap, poor network) can no longer create a second payment.
alter table fee_payments add column if not exists idempotency_key text;
create unique index if not exists fee_payments_idempotency_key_uniq
  on fee_payments (student_id, idempotency_key)
  where idempotency_key is not null;

-- ── Payroll: one posting per school per month ──
alter table expenses add column if not exists payroll_key text;
create unique index if not exists expenses_payroll_key_uniq
  on expenses (school_id, payroll_key)
  where payroll_key is not null;

-- ── Attendance: the register offers "Excused" ──
alter table attendance_records drop constraint if exists attendance_records_status_check;
alter table attendance_records add constraint attendance_records_status_check
  check (status in ('present','absent','late','excused','permission_withdrawn','left_without_permission'));

-- ── Money and marks must be real numbers ──
-- numeric accepts 'NaN', which turns every total it touches into NaN.
-- NOT VALID: applies to new and changed rows, leaves old rows alone.
alter table fee_payments drop constraint if exists fee_payments_amount_positive;
alter table fee_payments add constraint fee_payments_amount_positive
  check (amount_paid > 0 and amount_paid <> 'NaN'::numeric) not valid;

alter table assessment_scores drop constraint if exists assessment_scores_score_valid;
alter table assessment_scores add constraint assessment_scores_score_valid
  check (score is null or (score >= 0 and score <> 'NaN'::numeric)) not valid;

-- ── Uniqueness the code relies on ──
create index if not exists teachers_user_id_idx on teachers (user_id);

do $$
begin
  -- One invoice per Paystack charge, however often the webhook is delivered.
  if exists (select 1 from invoices where momo_reference is not null
             group by momo_reference having count(*) > 1) then
    raise warning '00011: invoices has repeated momo_reference values; unique index NOT created';
  else
    create unique index if not exists invoices_momo_reference_uniq
      on invoices (momo_reference) where momo_reference is not null;
  end if;

  -- A login belongs to one staff record, so to one school.
  if exists (select 1 from teachers where user_id is not null
             group by user_id having count(*) > 1) then
    raise warning '00011: some logins have more than one teachers row; unique index NOT created. CHECK THESE: a planted row can give access to another school';
  else
    create unique index if not exists teachers_user_id_uniq
      on teachers (user_id) where user_id is not null;
  end if;
end $$;
