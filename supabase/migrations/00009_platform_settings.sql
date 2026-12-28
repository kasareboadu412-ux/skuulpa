-- Platform-wide settings kept by the platform (super) admin, e.g. the Ghana
-- payroll tax rates (key 'gh_payroll_rates') used by every school's payroll.
-- Read and written only on the server with the service role: RLS is on and
-- no policy grants access to signed-in users.

create table if not exists platform_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by text
);

alter table platform_settings enable row level security;

-- Every past version of a setting, so a mistaken change can be traced.
create table if not exists platform_settings_history (
  id bigint generated always as identity primary key,
  key text not null,
  value jsonb not null,
  changed_at timestamptz not null default now(),
  changed_by text
);

alter table platform_settings_history enable row level security;

notify pgrst, 'reload schema';
