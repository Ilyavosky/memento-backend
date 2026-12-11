alter type public.job_stage add value if not exists 'drive_backup';

alter table public.assets
  add column if not exists drive_backup_status text not null default 'not_requested'
    check (drive_backup_status in ('not_requested', 'pending', 'succeeded', 'failed')),
  add column if not exists drive_backup_error text,
  add column if not exists drive_backed_up_at timestamptz;

alter table public.deliverables
  add column if not exists drive_backup_status text not null default 'not_requested'
    check (drive_backup_status in ('not_requested', 'pending', 'succeeded', 'failed')),
  add column if not exists drive_backup_error text,
  add column if not exists drive_backed_up_at timestamptz;

create table public.drive_connections (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  account_email text,
  folder_id text not null,
  folder_url text,
  refresh_token_ciphertext text not null,
  refresh_token_iv text not null,
  refresh_token_tag text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.drive_oauth_states (
  state_hash text primary key,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

alter table public.drive_connections enable row level security;
alter table public.drive_oauth_states enable row level security;
revoke all on public.drive_connections, public.drive_oauth_states from anon, authenticated;

create index drive_oauth_states_expires_at_idx on public.drive_oauth_states (expires_at);

drop policy if exists assets_select on public.assets;
create policy assets_select on public.assets
  for select to authenticated
  using (
    deleted_at is null
    and uploaded_by = (select auth.uid())
    or deleted_at is null and public.has_role(workspace_id, array['owner', 'editor']::public.workspace_role[])
  );

drop policy if exists jobs_select on public.jobs;
create policy jobs_select on public.jobs
  for select to authenticated
  using (public.has_role(workspace_id, array['owner', 'editor']::public.workspace_role[]));

drop policy if exists job_events_select on public.job_events;
create policy job_events_select on public.job_events
  for select to authenticated
  using (public.has_role(workspace_id, array['owner', 'editor']::public.workspace_role[]));

drop policy if exists memberships_select on public.memberships;
create policy memberships_select on public.memberships
  for select to authenticated
  using (public.has_role(workspace_id, array['owner']::public.workspace_role[]));
