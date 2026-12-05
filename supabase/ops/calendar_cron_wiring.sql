-- ============================================================
-- Calendar and booking cron wiring (run once, by hand, in the SQL editor)
-- ============================================================
--
-- The scheduled jobs call the edge functions through
-- private.invoke_edge_function (007), which reads three values from
-- private.app_settings. The migrations seed the rows EMPTY on purpose: the
-- service-role key must never sit in a migration file. Fill them here.
--
-- Replace the two placeholders before running:
--   <SERVICE_ROLE_KEY>            Supabase dashboard, Project Settings, API,
--                                 service_role. Paste it here and nowhere else.
--   <CALENDAR_SYNC_CRON_SECRET>   the value of CALENDAR_SYNC_CRON_SECRET in the
--                                 repo's .env.local (it is already set as the
--                                 function secret of the same name; the two
--                                 must match or calendar-sync answers 403).
--
-- Re-runnable: the updates overwrite, the schedules unschedule first.
-- ============================================================

update private.app_settings set value = 'https://aakuqolrqvhdavflrgav.supabase.co', updated_at = now() where key = 'project_url';
update private.app_settings set value = '<SERVICE_ROLE_KEY>',                        updated_at = now() where key = 'service_role_key';
update private.app_settings set value = '<CALENDAR_SYNC_CRON_SECRET>',               updated_at = now() where key = 'cron_secret';

create extension if not exists pg_cron with schema extensions;
create extension if not exists pg_net  with schema extensions;

do $$
begin
  perform cron.unschedule(jobname) from cron.job
   where jobname in ('calendar-sync', 'calendar-gc', 'booking-notify');

  -- Every 15 min: refresh each connected coach's busy windows from Google.
  perform cron.schedule('calendar-sync', '*/15 * * * *',
    $cron$select private.invoke_edge_function('calendar-sync')$cron$);

  -- Nightly: expire stale OAuth state rows.
  perform cron.schedule('calendar-gc', '17 4 * * *',
    $cron$select private.calendar_gc()$cron$);

  -- Every 5 min: send due booking emails (once RESEND_API_KEY is set) and
  -- retry bookings whose Google event push failed (five per run).
  -- booking-notify accepts the service-role bearer that invoke_edge_function sends.
  perform cron.schedule('booking-notify', '*/5 * * * *',
    $cron$select private.invoke_edge_function('booking-notify')$cron$);
end $$;

-- Verify: three active jobs, then a run row for calendar-sync within 15 minutes.
--   select jobname, schedule, active from cron.job order by jobname;
--   select jobname, status, return_message, start_time
--     from cron.job_run_details d join cron.job j using (jobid)
--    order by start_time desc limit 10;
-- Fire one poll now instead of waiting:
--   select private.invoke_edge_function('calendar-sync');
