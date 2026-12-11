do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.job_events;
    alter publication supabase_realtime add table public.jobs;
    alter publication supabase_realtime add table public.deliverables;
  end if;
end
$$;
