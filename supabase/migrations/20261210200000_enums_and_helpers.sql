create extension if not exists pgcrypto with schema extensions;

create type public.workspace_role as enum ('owner', 'editor', 'contributor', 'viewer');
create type public.workspace_status as enum ('draft', 'collecting', 'processing', 'ready', 'archived');
create type public.invitation_status as enum ('pending', 'accepted', 'revoked', 'expired');
create type public.asset_kind as enum ('photo', 'video', 'audio', 'note');
create type public.asset_status as enum ('pending', 'uploaded', 'analyzing', 'ready', 'failed');
create type public.job_stage as enum ('analysis', 'storyboard', 'render', 'delivery');
create type public.job_status as enum ('queued', 'running', 'succeeded', 'failed', 'cancelled');
create type public.agent_name as enum ('curator', 'narrator', 'designer', 'editor', 'reviewer');
create type public.event_status as enum ('started', 'succeeded', 'failed', 'skipped');
create type public.deliverable_kind as enum ('video', 'collage', 'timeline', 'cover');
create type public.deliverable_status as enum ('pending', 'ready', 'failed');

create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
