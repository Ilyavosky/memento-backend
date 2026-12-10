create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 80),
  avatar_url text,
  preferences jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  description text check (char_length(description) <= 2000),
  tone text not null default 'warm' check (tone in ('warm', 'funny', 'nostalgic', 'epic', 'minimal')),
  status public.workspace_status not null default 'draft',
  settings jsonb not null default '{}'::jsonb,
  max_assets integer not null default 60 check (max_assets between 1 and 500),
  max_renders integer not null default 5 check (max_renders between 0 and 50),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index workspaces_owner_id_idx on public.workspaces (owner_id);

create table public.memberships (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.workspace_role not null,
  joined_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create index memberships_user_id_idx on public.memberships (user_id);
create unique index memberships_one_owner_idx on public.memberships (workspace_id) where role = 'owner';

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  email text check (email is null or email = lower(email)),
  token_hash text not null unique,
  role public.workspace_role not null default 'contributor' check (role <> 'owner'),
  status public.invitation_status not null default 'pending',
  expires_at timestamptz not null,
  invited_by uuid not null references auth.users (id) on delete cascade,
  accepted_by uuid references auth.users (id) on delete set null,
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);

create index invitations_workspace_id_idx on public.invitations (workspace_id, status);

create table public.assets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  uploaded_by uuid not null references auth.users (id) on delete cascade,
  kind public.asset_kind not null,
  mime_type text not null,
  original_name text check (char_length(original_name) <= 255),
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 524288000),
  r2_key text unique,
  drive_file_id text,
  status public.asset_status not null default 'pending',
  captured_at timestamptz,
  context_note text check (char_length(context_note) <= 1000),
  failure_reason text,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index assets_workspace_id_idx on public.assets (workspace_id, created_at) where deleted_at is null;
create index assets_uploaded_by_idx on public.assets (uploaded_by);
create index assets_status_idx on public.assets (workspace_id, status) where deleted_at is null;

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  requested_by uuid not null references auth.users (id) on delete cascade,
  stage public.job_stage not null,
  status public.job_status not null default 'queued',
  progress smallint not null default 0 check (progress between 0 and 100),
  attempt smallint not null default 0 check (attempt >= 0),
  max_attempts smallint not null default 3 check (max_attempts between 1 and 10),
  payload jsonb not null default '{}'::jsonb,
  idempotency_key text,
  error text,
  locked_by text,
  locked_at timestamptz,
  scheduled_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index jobs_idempotency_idx on public.jobs (workspace_id, stage, idempotency_key) where idempotency_key is not null;
create index jobs_queue_idx on public.jobs (scheduled_at) where status = 'queued';
create index jobs_workspace_id_idx on public.jobs (workspace_id, created_at desc);

create table public.job_events (
  id bigint generated always as identity primary key,
  job_id uuid not null references public.jobs (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  agent public.agent_name,
  status public.event_status not null,
  message text check (char_length(message) <= 500),
  created_at timestamptz not null default now()
);

create index job_events_job_id_idx on public.job_events (job_id, id);
create index job_events_workspace_id_idx on public.job_events (workspace_id, id);

create table public.deliverables (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  job_id uuid references public.jobs (id) on delete set null,
  kind public.deliverable_kind not null,
  status public.deliverable_status not null default 'pending',
  version integer not null default 1 check (version >= 1),
  mime_type text,
  size_bytes bigint check (size_bytes is null or size_bytes > 0),
  r2_key text,
  drive_file_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, kind, version)
);

create index deliverables_workspace_id_idx on public.deliverables (workspace_id, created_at desc);
create index deliverables_job_id_idx on public.deliverables (job_id);

create trigger profiles_set_updated_at before update on public.profiles
  for each row execute function public.set_updated_at();
create trigger workspaces_set_updated_at before update on public.workspaces
  for each row execute function public.set_updated_at();
create trigger assets_set_updated_at before update on public.assets
  for each row execute function public.set_updated_at();
create trigger jobs_set_updated_at before update on public.jobs
  for each row execute function public.set_updated_at();
create trigger deliverables_set_updated_at before update on public.deliverables
  for each row execute function public.set_updated_at();
