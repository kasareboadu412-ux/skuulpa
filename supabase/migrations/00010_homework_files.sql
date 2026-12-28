-- Homework files: teachers attach worksheets to homework, parents hand in the
-- finished work. Files live in a private storage bucket; the app reads and
-- writes them on the server and hands out short-lived links, so no storage
-- policy grants signed-in users direct access.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('homework', 'homework', false, 10485760, array[
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
  'text/plain'
])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- What a submission is marked out of (default 10).
alter table homework add column if not exists max_score numeric(6,2) default 10;

-- One hand-in per child and homework. Handing in again replaces the files.
create table if not exists homework_submissions (
  id uuid primary key default gen_random_uuid(),
  homework_id uuid not null references homework(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  files jsonb not null default '[]',
  note text,
  submitted_at timestamptz not null default now(),
  submitted_by_phone text,
  is_late boolean not null default false,
  score numeric(6,2),
  teacher_comment text,
  marked_at timestamptz,
  marked_by uuid,
  unique (homework_id, student_id)
);

create index if not exists homework_submissions_homework_idx on homework_submissions (homework_id);

alter table homework_submissions enable row level security;

notify pgrst, 'reload schema';
