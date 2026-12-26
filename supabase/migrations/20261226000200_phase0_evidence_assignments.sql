-- Phase 0 fixes for four findings from the expansion audit (docs/expansion/01 §1.10, ADR-05, ADR-06):
--   F-1  Evidence files could be deleted after a job was completed or cancelled.
--   F-2  A worker kept the customer's address indefinitely after completing a job.
--   F-3  A completed job kept blocking the worker's whole scheduled time window.
--   F-4  booking_events relied on revoked grants only; it had no immutability trigger.
-- Nothing is dropped or rewritten destructively. The overlap constraint is replaced by a strictly
-- weaker one, so no existing row can violate it.

-- -----------------------------------------------------------------------------
-- F-3: completion ends the assignment's hold on the worker's time
-- -----------------------------------------------------------------------------
-- `active` keeps its meaning (the worker on this work order; job history access). `ended_at` says
-- the work is finished, which releases the time window (here) and the address (F-2, below).
alter table public.work_order_assignments add column ended_at timestamptz;
comment on column public.work_order_assignments.ended_at is
  'Set when the work order is completed. Releases the worker''s time window and address access; job history access stays.';

update public.work_order_assignments a
   set ended_at = coalesce(w.completed_at, now())
  from public.work_orders w
 where w.id = a.work_order_id and a.active and a.ended_at is null and w.status = 'completed';

alter table public.work_order_assignments drop constraint work_order_assignments_no_overlap;
alter table public.work_order_assignments add constraint work_order_assignments_no_overlap
  exclude using gist (worker_id with =, time_window with &&) where (active and ended_at is null);

-- Same body as 20261025001100, plus the one statement that sets ended_at on completion.
create or replace function public.update_work_order_status(p_work_order uuid, p_status text, p_notes text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_wo public.work_orders%rowtype;
  v_allowed boolean;
begin
  select * into v_wo from public.work_orders where id = p_work_order for update;
  if not found or not (private.has_organization_permission(v_wo.organization_id, 'work_orders.manage') or private.is_assigned_worker(p_work_order)) then
    perform private.raise_app_error('not_found', 'Work order not found.');
  end if;
  v_allowed := (v_wo.status, p_status) in (('assigned', 'en_route'), ('assigned', 'in_progress'), ('en_route', 'in_progress'),
                                            ('in_progress', 'completed'), ('scheduled', 'cancelled'), ('assigned', 'cancelled'));
  if not v_allowed then
    perform private.raise_app_error('invalid_transition', 'That status change is not allowed.');
  end if;
  if p_status = 'cancelled' and not private.has_organization_permission(v_wo.organization_id, 'work_orders.manage') then
    perform private.raise_app_error('forbidden', 'Only dispatchers can cancel work orders.');
  end if;
  if p_status = 'completed' and exists (select 1 from public.work_order_checklist_items where work_order_id = p_work_order and not is_done) then
    perform private.raise_app_error('checklist_incomplete', 'Finish the checklist before completing the job.');
  end if;
  if p_status = 'completed' and coalesce(btrim(p_notes), '') = ''
     and not exists (select 1 from public.files where entity_type = 'work_order' and entity_id = p_work_order and purpose in ('after_photo', 'evidence')) then
    perform private.raise_app_error('evidence_required', 'Add completion notes or an "after" photo before completing the job.');
  end if;
  update public.work_orders set status = p_status, completion_notes = coalesce(p_notes, completion_notes),
    completed_at = case when p_status = 'completed' then now() else completed_at end
  where id = p_work_order;
  if p_status = 'cancelled' then
    update public.work_order_assignments set active = false, unassigned_at = now() where work_order_id = p_work_order and active;
  elsif p_status = 'completed' then
    -- The assignment stays active (job history), but stops holding the worker's time and the address.
    update public.work_order_assignments set ended_at = now() where work_order_id = p_work_order and active and ended_at is null;
  end if;
  if v_wo.booking_id is not null and p_status = 'in_progress' then
    update public.bookings set status = 'in_progress' where id = v_wo.booking_id and status = 'confirmed';
  elsif v_wo.booking_id is not null and p_status = 'completed' then
    update public.bookings set status = 'completed', completed_at = now() where id = v_wo.booking_id and status in ('confirmed', 'in_progress');
    perform private.log_booking_event(v_wo.booking_id, 'provider', 'complete', 'in_progress', 'completed', jsonb_build_object('work_order_id', p_work_order));
  end if;
end;
$$;

-- -----------------------------------------------------------------------------
-- F-2: the worker's address access ends with the job
-- -----------------------------------------------------------------------------
-- is_assigned_worker() is unchanged: it still answers "may this worker see the job at all".
create or replace function private.is_current_worker(p_work_order uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.work_order_assignments
                  where work_order_id = p_work_order and worker_id = (select auth.uid()) and active and ended_at is null);
$$;
revoke all on function private.is_current_worker(uuid) from public;
grant execute on function private.is_current_worker(uuid) to authenticated, service_role;

create or replace function public.work_order_location(p_work_order uuid)
returns table (property_name text, address_line text, barangay text, city_municipality text, province text, postal_code text, notes text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.name, p.address_line, p.barangay, p.city_municipality, p.province, p.postal_code, p.notes
  from public.work_orders w
  left join public.bookings b on b.id = w.booking_id
  left join public.projects pr on pr.id = w.project_id
  join public.properties p on p.id = coalesce(b.property_id, pr.property_id)
  where w.id = p_work_order
    and (private.has_organization_permission(w.organization_id, 'work_orders.manage') or private.is_current_worker(w.id));
$$;

create or replace function public.booking_location(p_booking uuid)
returns table (property_name text, address_line text, barangay text, city_municipality text, province text, postal_code text, latitude numeric, longitude numeric, notes text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.name, p.address_line, p.barangay, p.city_municipality, p.province, p.postal_code, p.latitude, p.longitude, p.notes
  from public.bookings b join public.properties p on p.id = b.property_id
  where b.id = p_booking
    and (private.has_household_permission(b.household_id, 'services.view')
         or (b.status in ('confirmed', 'in_progress', 'completed') and private.is_organization_member(b.organization_id)
             and (private.has_organization_permission(b.organization_id, 'bookings.view')
                  or exists (select 1 from public.work_orders w join public.work_order_assignments a on a.work_order_id = w.id
                             where w.booking_id = b.id and a.worker_id = auth.uid() and a.active and a.ended_at is null))));
$$;

-- -----------------------------------------------------------------------------
-- F-1: evidence on a closed work order cannot be deleted
-- -----------------------------------------------------------------------------
-- Uploads are unchanged. Only deletion is refused, for the file row and for the stored object.
create or replace function private.file_delete_locked(p_entity_type text, p_entity_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_entity_type = 'work_order'
     and exists (select 1 from public.work_orders where id = p_entity_id and status in ('completed', 'cancelled'));
$$;
revoke all on function private.file_delete_locked(text, uuid) from public;
grant execute on function private.file_delete_locked(text, uuid) to authenticated, service_role;

drop policy files_delete on public.files;
create policy files_delete on public.files for delete to authenticated using (
  (select private.can_access_file_row(household_id, entity_type, entity_id, 'manage'))
  and not (select private.file_delete_locked(entity_type, entity_id))
);

-- Object names are <household>/<entity type>/<entity id>/<file>; can_access_household_object() has
-- already checked that shape before this is reached.
create or replace function private.household_object_delete_locked(p_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_parts text[] := string_to_array(p_name, '/');
begin
  if array_length(v_parts, 1) <> 4 or v_parts[2] <> 'work_order'
     or v_parts[3] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  return private.file_delete_locked(v_parts[2], v_parts[3]::uuid);
end;
$$;
revoke all on function private.household_object_delete_locked(text) from public;
grant execute on function private.household_object_delete_locked(text) to authenticated, service_role;

drop policy household_files_delete on storage.objects;
create policy household_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'household-files'
         and (select private.can_access_household_object(name, 'manage'))
         and not (select private.household_object_delete_locked(name)));

-- -----------------------------------------------------------------------------
-- F-4: the booking timeline is append-only
-- -----------------------------------------------------------------------------
-- Same pattern as stock_movements: API roles (including service_role) cannot change or remove a
-- row; the owner is exempt so that deleting a booking still cascades.
create trigger booking_events_immutable before update or delete on public.booking_events
  for each row when (current_user <> 'postgres') execute function private.prevent_audit_mutation();
revoke update, delete, truncate on public.booking_events from anon, authenticated, service_role;
