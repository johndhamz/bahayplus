-- Phase 0 fixes F-1 to F-4 (migration 20261226000200) and write-revocation for the service tables.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

-- F-3: only unfinished, active assignments hold a worker's time.
select has_column('public', 'work_order_assignments', 'ended_at', 'assignments record when the work ended');
select is(
  (select pg_get_constraintdef(oid) from pg_constraint
    where conrelid = 'public.work_order_assignments'::regclass and conname = 'work_order_assignments_no_overlap'),
  'EXCLUDE USING gist (worker_id WITH =, time_window WITH &&) WHERE ((active AND (ended_at IS NULL)))',
  'the overlap rule ignores assignments whose work has ended');

-- F-2: both address functions check that the work has not ended.
select ok(
  (select prosrc like '%is_current_worker%' from pg_proc where oid = 'public.work_order_location(uuid)'::regprocedure),
  'work_order_location gives the worker the address only while the job is unfinished');
select ok(
  (select prosrc like '%a.ended_at is null%' from pg_proc where oid = 'public.booking_location(uuid)'::regprocedure),
  'booking_location gives the worker the address only while the job is unfinished');

-- F-1: both delete policies consult the lock.
select ok(
  (select pg_get_expr(polqual, polrelid) like '%file_delete_locked%' from pg_policy
    where polrelid = 'public.files'::regclass and polname = 'files_delete'),
  'files_delete refuses files on a closed work order');
select ok(
  (select pg_get_expr(polqual, polrelid) like '%household_object_delete_locked%' from pg_policy
    where polrelid = 'storage.objects'::regclass and polname = 'household_files_delete'),
  'household_files_delete refuses stored objects on a closed work order');
select ok(not private.file_delete_locked('asset', gen_random_uuid())
          and not private.household_object_delete_locked(gen_random_uuid() || '/asset/' || gen_random_uuid() || '/a.jpg')
          and not private.household_object_delete_locked('not-a-path'),
  'the lock never applies to other record types or malformed names');

-- F-4: no API role may change or remove a booking event.
select is(
  (select array_agg(r || ':' || p order by r, p)
     from unnest(array['anon', 'authenticated', 'service_role']) r, unnest(array['update', 'delete', 'truncate']) p
    where has_table_privilege(r, 'public.booking_events', p)),
  null, 'no API role holds update, delete or truncate on booking_events');

-- PG-08: service records are written only through functions.
select is(
  (select array_agg(t || ':' || p order by t, p)
     from unnest(array['bookings', 'booking_events', 'service_requests', 'work_orders', 'work_order_assignments']) t,
          unnest(array['insert', 'update', 'delete']) p
    where has_table_privilege('authenticated', 'public.' || t, p)),
  null, 'signed-in users cannot write bookings, requests, work orders or assignments directly');

select * from finish();
rollback;
