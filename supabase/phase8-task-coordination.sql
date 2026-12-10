-- Phase 8: task scale, access params, team coordination
-- Run in Supabase → SQL Editor after phase7-community.sql

alter table public.reports add column if not exists scale text default 'medium'
  check (scale in ('small', 'medium', 'large'));
alter table public.reports add column if not exists bins_nearby boolean;
alter table public.reports add column if not exists cleanup_by_hand boolean default true;
alter table public.reports add column if not exists transit_accessible boolean;

alter table public.tasks add column if not exists scale text not null default 'small'
  check (scale in ('small', 'medium', 'large'));
alter table public.tasks add column if not exists bins_nearby boolean;
alter table public.tasks add column if not exists cleanup_by_hand boolean default true;
alter table public.tasks add column if not exists transit_accessible boolean;
alter table public.tasks add column if not exists min_participants integer not null default 1;
alter table public.tasks add column if not exists coordination_status text not null default 'solo'
  check (coordination_status in ('solo', 'gathering', 'force_vote', 'ready', 'accepted'));
alter table public.tasks add column if not exists force_requested_by uuid references auth.users(id) on delete set null;

create table if not exists public.task_participants (
  task_id uuid not null references public.tasks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  force_vote boolean,
  primary key (task_id, user_id)
);

alter table public.task_participants enable row level security;

drop policy if exists "Task participants read all" on public.task_participants;
create policy "Task participants read all"
  on public.task_participants for select
  to authenticated
  using (true);

drop policy if exists "Task participants insert own" on public.task_participants;
create policy "Task participants insert own"
  on public.task_participants for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Task participants update own vote" on public.task_participants;
create policy "Task participants update own vote"
  on public.task_participants for update
  to authenticated
  using (auth.uid() = user_id);

create or replace function public.task_min_participants(p_scale text)
returns integer
language sql
immutable
as $$
  select case p_scale
    when 'large' then 10
    when 'medium' then 5
    else 1
  end;
$$;

create or replace function public.get_task_coordination(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v_task public.tasks%rowtype;
  v_count integer;
begin
  select * into v_task from public.tasks where id = p_task_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;

  select count(*)::integer into v_count
  from public.task_participants where task_id = p_task_id;

  return jsonb_build_object(
    'participant_count', v_count,
    'min_participants', v_task.min_participants,
    'coordination_status', v_task.coordination_status,
    'participant_ids', coalesce((
      select jsonb_agg(user_id) from public.task_participants where task_id = p_task_id
    ), '[]'::jsonb),
    'force_take', case
      when v_task.force_requested_by is null then null
      else jsonb_build_object(
        'requested_by', v_task.force_requested_by,
        'votes', coalesce((
          select jsonb_object_agg(user_id::text, force_vote)
          from public.task_participants
          where task_id = p_task_id and force_vote is not null
        ), '{}'::jsonb)
      )
    end
  );
end;
$$;

create or replace function public.join_task_coordination(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_task public.tasks%rowtype;
  v_count integer;
begin
  if v_uid is null then raise exception 'auth required'; end if;

  select * into v_task from public.tasks where id = p_task_id and status = 'open';
  if not found then raise exception 'task not found'; end if;

  insert into public.task_participants (task_id, user_id)
  values (p_task_id, v_uid)
  on conflict do nothing;

  select count(*)::integer into v_count from public.task_participants where task_id = p_task_id;

  if v_count >= v_task.min_participants then
    update public.tasks
    set coordination_status = 'ready', force_requested_by = null
    where id = p_task_id;
    update public.task_participants set force_vote = null where task_id = p_task_id;
  elsif v_task.coordination_status = 'solo' and v_task.min_participants > 1 then
    update public.tasks set coordination_status = 'gathering' where id = p_task_id;
  end if;

  return public.get_task_coordination(p_task_id);
end;
$$;

create or replace function public.request_force_take(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_task public.tasks%rowtype;
  v_count integer;
begin
  if v_uid is null then raise exception 'auth required'; end if;

  select * into v_task from public.tasks where id = p_task_id and status = 'open';
  if not found then raise exception 'task not found'; end if;

  if not exists (select 1 from public.task_participants where task_id = p_task_id and user_id = v_uid) then
    raise exception 'not a participant';
  end if;

  select count(*)::integer into v_count from public.task_participants where task_id = p_task_id;
  if v_count >= v_task.min_participants then
    return public.get_task_coordination(p_task_id);
  end if;

  update public.tasks
  set coordination_status = 'force_vote', force_requested_by = v_uid
  where id = p_task_id;

  update public.task_participants set force_vote = null where task_id = p_task_id;

  return public.get_task_coordination(p_task_id);
end;
$$;

create or replace function public.confirm_force_take(p_task_id uuid, p_confirm boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_task public.tasks%rowtype;
  v_requester uuid;
  v_others integer;
  v_rejected integer;
begin
  if v_uid is null then raise exception 'auth required'; end if;

  select * into v_task from public.tasks where id = p_task_id;
  if not found then raise exception 'task not found'; end if;

  v_requester := v_task.force_requested_by;
  if v_requester is null then return public.get_task_coordination(p_task_id); end if;
  if v_uid = v_requester then raise exception 'requester cannot vote'; end if;

  if not exists (select 1 from public.task_participants where task_id = p_task_id and user_id = v_uid) then
    raise exception 'not a participant';
  end if;

  update public.task_participants
  set force_vote = p_confirm
  where task_id = p_task_id and user_id = v_uid;

  select count(*) into v_others
  from public.task_participants
  where task_id = p_task_id and user_id <> v_requester;

  select count(*) into v_rejected
  from public.task_participants
  where task_id = p_task_id and user_id <> v_requester and force_vote is not null and force_vote = false;

  if v_rejected > 0 then
    update public.tasks set coordination_status = 'gathering', force_requested_by = null where id = p_task_id;
    update public.task_participants set force_vote = null where task_id = p_task_id;
    return public.get_task_coordination(p_task_id);
  end if;

  if (select count(*) from public.task_participants
      where task_id = p_task_id and user_id <> v_requester and force_vote is null) = 0 then
    update public.tasks set coordination_status = 'ready', force_requested_by = null where id = p_task_id;
  end if;

  return public.get_task_coordination(p_task_id);
end;
$$;

revoke all on function public.get_task_coordination(uuid) from public;
grant execute on function public.get_task_coordination(uuid) to authenticated, anon;
revoke all on function public.join_task_coordination(uuid) from public;
grant execute on function public.join_task_coordination(uuid) to authenticated;
revoke all on function public.request_force_take(uuid) from public;
grant execute on function public.request_force_take(uuid) to authenticated;
revoke all on function public.confirm_force_take(uuid, boolean) from public;
grant execute on function public.confirm_force_take(uuid, boolean) to authenticated;

-- Allow reading open tasks with coordination fields (extend existing policy via new select on gathering tasks)
drop policy if exists "Public read open tasks" on public.tasks;
create policy "Public read open tasks"
  on public.tasks for select
  using (status in ('open', 'accepted'));
