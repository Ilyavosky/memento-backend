create function public.is_member(p_workspace uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.workspace_id = p_workspace and m.user_id = (select auth.uid())
  );
$$;

create function public.has_role(p_workspace uuid, p_roles public.workspace_role[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.workspace_id = p_workspace
      and m.user_id = (select auth.uid())
      and m.role = any (p_roles)
  );
$$;

create function public.shares_workspace(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships mine
    join public.memberships theirs on theirs.workspace_id = mine.workspace_id
    where mine.user_id = (select auth.uid()) and theirs.user_id = p_user
  );
$$;

create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (user_id, display_name)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), nullif(split_part(coalesce(new.email, ''), '@', 1), ''), 'Usuario')
  )
  on conflict (user_id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.handle_new_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.memberships (workspace_id, user_id, role)
  values (new.id, new.owner_id, 'owner');
  return new;
end;
$$;

create trigger on_workspace_created
  after insert on public.workspaces
  for each row execute function public.handle_new_workspace();

create function public.create_invitation(
  p_workspace uuid,
  p_email text default null,
  p_role public.workspace_role default 'contributor',
  p_ttl_hours integer default 168
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token text;
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if not public.has_role(p_workspace, array['owner']::public.workspace_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_role = 'owner' then
    raise exception 'invalid_role' using errcode = '22023';
  end if;
  if p_ttl_hours < 1 or p_ttl_hours > 720 then
    raise exception 'invalid_ttl' using errcode = '22023';
  end if;

  v_token := encode(extensions.gen_random_bytes(24), 'hex');

  insert into public.invitations (workspace_id, email, token_hash, role, expires_at, invited_by)
  values (
    p_workspace,
    nullif(lower(trim(p_email)), ''),
    encode(extensions.digest(v_token, 'sha256'), 'hex'),
    p_role,
    now() + make_interval(hours => p_ttl_hours),
    (select auth.uid())
  );

  return v_token;
end;
$$;

create function public.accept_invitation(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.invitations;
  v_user uuid := (select auth.uid());
  v_email text;
begin
  if v_user is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into v_inv
  from public.invitations
  where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
  for update;

  if not found or v_inv.status <> 'pending' then
    raise exception 'invalid_invitation' using errcode = 'P0001';
  end if;

  if v_inv.expires_at < now() then
    update public.invitations set status = 'expired' where id = v_inv.id;
    raise exception 'expired_invitation' using errcode = 'P0001';
  end if;

  if v_inv.email is not null then
    select lower(u.email) into v_email from auth.users u where u.id = v_user;
    if v_email is distinct from v_inv.email then
      raise exception 'email_mismatch' using errcode = '42501';
    end if;
  end if;

  insert into public.memberships (workspace_id, user_id, role)
  values (v_inv.workspace_id, v_user, v_inv.role)
  on conflict (workspace_id, user_id) do nothing;

  update public.invitations
  set status = 'accepted', accepted_by = v_user, accepted_at = now()
  where id = v_inv.id;

  return v_inv.workspace_id;
end;
$$;

create function public.revoke_invitation(p_invitation uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace uuid;
begin
  select workspace_id into v_workspace from public.invitations where id = p_invitation;
  if v_workspace is null or not public.has_role(v_workspace, array['owner']::public.workspace_role[]) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.invitations set status = 'revoked' where id = p_invitation and status = 'pending';
end;
$$;

create function public.claim_next_job(p_worker text, p_lock_seconds integer default 300)
returns setof public.jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with next_job as (
    select j.id
    from public.jobs j
    where (j.status = 'queued' and j.scheduled_at <= now())
       or (j.status = 'running' and j.locked_at < now() - make_interval(secs => p_lock_seconds))
    order by j.scheduled_at
    for update skip locked
    limit 1
  )
  update public.jobs j
  set status = 'running',
      locked_by = p_worker,
      locked_at = now(),
      started_at = coalesce(j.started_at, now()),
      attempt = j.attempt + 1
  from next_job
  where j.id = next_job.id
  returning j.*;
end;
$$;

create function public.complete_job(p_job uuid, p_ok boolean, p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.jobs;
begin
  select * into v_job from public.jobs where id = p_job for update;
  if not found then
    raise exception 'job_not_found' using errcode = 'P0002';
  end if;

  if p_ok then
    update public.jobs
    set status = 'succeeded', progress = 100, error = null, finished_at = now(), locked_by = null, locked_at = null
    where id = p_job;
  elsif v_job.attempt < v_job.max_attempts then
    update public.jobs
    set status = 'queued', error = p_error, locked_by = null, locked_at = null,
        scheduled_at = now() + make_interval(secs => 15 * v_job.attempt)
    where id = p_job;
  else
    update public.jobs
    set status = 'failed', error = p_error, finished_at = now(), locked_by = null, locked_at = null
    where id = p_job;
  end if;
end;
$$;

revoke all on function public.create_invitation(uuid, text, public.workspace_role, integer) from public, anon;
revoke all on function public.accept_invitation(text) from public, anon;
revoke all on function public.revoke_invitation(uuid) from public, anon;
revoke all on function public.claim_next_job(text, integer) from public, anon, authenticated;
revoke all on function public.complete_job(uuid, boolean, text) from public, anon, authenticated;
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.handle_new_workspace() from public, anon, authenticated;
revoke all on function public.is_member(uuid) from public, anon;
revoke all on function public.has_role(uuid, public.workspace_role[]) from public, anon;
revoke all on function public.shares_workspace(uuid) from public, anon;

grant execute on function public.create_invitation(uuid, text, public.workspace_role, integer) to authenticated;
grant execute on function public.accept_invitation(text) to authenticated;
grant execute on function public.revoke_invitation(uuid) to authenticated;
grant execute on function public.is_member(uuid) to authenticated;
grant execute on function public.has_role(uuid, public.workspace_role[]) to authenticated;
grant execute on function public.shares_workspace(uuid) to authenticated;
grant execute on function public.claim_next_job(text, integer) to service_role;
grant execute on function public.complete_job(uuid, boolean, text) to service_role;
