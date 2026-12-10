import { getSupabase } from "./supabase-client.js";

/** Demo leaderboard when Supabase RPC is not deployed yet. */
export const DEMO_COMMUNITY = [
  {
    user_id: "demo-1",
    display_name: "Alice",
    points: 2840,
    reports_total: 8,
    reports_approved: 6,
    cleanups_approved: 12
  },
  {
    user_id: "demo-2",
    display_name: "Mikhail",
    points: 1920,
    reports_total: 12,
    reports_approved: 9,
    cleanups_approved: 7
  },
  {
    user_id: "demo-3",
    display_name: "Sofia",
    points: 860,
    reports_total: 6,
    reports_approved: 5,
    cleanups_approved: 2
  },
  {
    user_id: "demo-4",
    display_name: "Denis",
    points: 240,
    reports_total: 3,
    reports_approved: 1,
    cleanups_approved: 1
  },
  {
    user_id: "demo-5",
    display_name: "Nina",
    points: 0,
    reports_total: 1,
    reports_approved: 0,
    cleanups_approved: 0
  }
];

export async function loadCommunityLeaderboard() {
  const supabase = getSupabase();
  const { data, error } = await supabase.rpc("get_community_leaderboard");
  if (error) throw error;
  return (data || []).map(normalizeMember);
}

function normalizeMember(row) {
  return {
    user_id: row.user_id,
    display_name: row.display_name || "Member",
    points: row.points ?? 0,
    reports_total: Number(row.reports_total ?? 0),
    reports_approved: Number(row.reports_approved ?? 0),
    cleanups_approved: Number(row.cleanups_approved ?? 0),
    confirmed_impact: Number(row.confirmed_impact ?? 0)
  };
}
