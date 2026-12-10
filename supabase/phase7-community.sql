-- Phase 7: community leaderboard & reputation stats
-- Run in Supabase → SQL Editor after phase6-email-auth.sql

create or replace function public.get_community_leaderboard()
returns table (
  user_id uuid,
  display_name text,
  points integer,
  reports_total bigint,
  reports_approved bigint,
  cleanups_approved bigint,
  confirmed_impact bigint
)
language sql
security definer
set search_path = public
stable
as $$
  select
    p.id as user_id,
    p.display_name,
    p.points,
    coalesce(r.total, 0)::bigint as reports_total,
    coalesce(r.approved, 0)::bigint as reports_approved,
    coalesce(s.approved, 0)::bigint as cleanups_approved,
    (coalesce(r.approved, 0) + coalesce(s.approved, 0))::bigint as confirmed_impact
  from public.profiles p
  left join (
    select
      user_id,
      count(*)::bigint as total,
      count(*) filter (where status = 'approved')::bigint as approved
    from public.reports
    group by user_id
  ) r on r.user_id = p.id
  left join (
    select
      user_id,
      count(*) filter (where status = 'approved')::bigint as approved
    from public.submissions
    group by user_id
  ) s on s.user_id = p.id
  where coalesce(r.total, 0) > 0
     or coalesce(s.approved, 0) > 0
     or p.points > 0
  order by p.points desc, p.display_name asc
  limit 100;
$$;

revoke all on function public.get_community_leaderboard() from public;
grant execute on function public.get_community_leaderboard() to anon, authenticated;
