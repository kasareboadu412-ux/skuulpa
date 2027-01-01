-- ============================================
-- 00014 — Messages between parents and school
-- ============================================
--
-- Run BEFORE the matching code is deployed. Older code ignores these tables.
-- Safe to run more than once.

-- One conversation per child, parent login and recipient: a teacher, or the
-- school office (teacher_id is null: the owner and admins share it).
create table if not exists message_threads (
  id uuid primary key default gen_random_uuid(),
  school_id uuid not null references schools(id) on delete cascade,
  student_id uuid not null references students(id) on delete cascade,
  teacher_id uuid references teachers(id) on delete cascade,
  parent_user_id uuid not null,
  parent_phone text not null,
  last_body text,
  last_at timestamptz not null default now(),
  parent_unread boolean not null default false,
  staff_unread boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists message_threads_one_each
  on message_threads (student_id, parent_user_id, coalesce(teacher_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index if not exists message_threads_school_idx on message_threads (school_id, last_at desc);
create index if not exists message_threads_parent_idx on message_threads (parent_user_id);

create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references message_threads(id) on delete cascade,
  from_parent boolean not null,
  sender_user_id uuid not null,
  sender_name text,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists messages_thread_idx on messages (thread_id, created_at desc);

-- The list preview and the unread marks always match the messages.
create or replace function message_sent() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  update message_threads set
    last_body = left(new.body, 140),
    last_at = new.created_at,
    staff_unread = staff_unread or new.from_parent,
    parent_unread = parent_unread or not new.from_parent
  where id = new.thread_id;
  return new;
end $$;
drop trigger if exists messages_sent on messages;
create trigger messages_sent after insert on messages for each row execute function message_sent();

-- Only the app's server reads and writes these.
alter table message_threads enable row level security;
alter table messages enable row level security;
revoke all on message_threads, messages from anon, authenticated;
grant all on message_threads, messages to service_role;

notify pgrst, 'reload schema';
