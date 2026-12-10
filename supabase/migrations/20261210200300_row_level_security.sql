alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.memberships enable row level security;
alter table public.invitations enable row level security;
alter table public.assets enable row level security;
alter table public.jobs enable row level security;
alter table public.job_events enable row level security;
alter table public.deliverables enable row level security;

revoke all on all tables in schema public from anon;
revoke all on all tables in schema public from authenticated;

grant select, update (display_name, avatar_url, preferences) on public.profiles to authenticated;
grant select, insert (owner_id, name, description, tone, settings), update (name, description, tone, settings, status), delete on public.workspaces to authenticated;
grant select, update (role), delete on public.memberships to authenticated;
grant select (id, workspace_id, email, role, status, expires_at, invited_by, created_at, accepted_by, accepted_at) on public.invitations to authenticated;
grant select, update (context_note, captured_at, deleted_at) on public.assets to authenticated;
grant select on public.jobs to authenticated;
grant select on public.job_events to authenticated;
grant select on public.deliverables to authenticated;

create policy profiles_select on public.profiles
  for select to authenticated
  using (user_id = (select auth.uid()) or public.shares_workspace(user_id));

create policy profiles_update_own on public.profiles
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy workspaces_select on public.workspaces
  for select to authenticated
  using (owner_id = (select auth.uid()) or public.is_member(id));

create policy workspaces_insert on public.workspaces
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy workspaces_update on public.workspaces
  for update to authenticated
  using (public.has_role(id, array['owner']::public.workspace_role[]))
  with check (public.has_role(id, array['owner']::public.workspace_role[]));

create policy workspaces_delete on public.workspaces
  for delete to authenticated
  using (public.has_role(id, array['owner']::public.workspace_role[]));

create policy memberships_select on public.memberships
  for select to authenticated
  using (public.is_member(workspace_id));

create policy memberships_update_role on public.memberships
  for update to authenticated
  using (public.has_role(workspace_id, array['owner']::public.workspace_role[]) and role <> 'owner')
  with check (role <> 'owner');

create policy memberships_delete on public.memberships
  for delete to authenticated
  using (
    role <> 'owner'
    and (
      user_id = (select auth.uid())
      or public.has_role(workspace_id, array['owner']::public.workspace_role[])
    )
  );

create policy invitations_select on public.invitations
  for select to authenticated
  using (public.has_role(workspace_id, array['owner']::public.workspace_role[]));

create policy assets_select on public.assets
  for select to authenticated
  using (public.is_member(workspace_id) and deleted_at is null);

create policy assets_update on public.assets
  for update to authenticated
  using (
    uploaded_by = (select auth.uid())
    or public.has_role(workspace_id, array['owner', 'editor']::public.workspace_role[])
  )
  with check (
    uploaded_by = (select auth.uid())
    or public.has_role(workspace_id, array['owner', 'editor']::public.workspace_role[])
  );

create policy jobs_select on public.jobs
  for select to authenticated
  using (public.is_member(workspace_id));

create policy job_events_select on public.job_events
  for select to authenticated
  using (public.is_member(workspace_id));

create policy deliverables_select on public.deliverables
  for select to authenticated
  using (public.is_member(workspace_id));
