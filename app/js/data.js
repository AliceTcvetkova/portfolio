/** Fallback when Supabase is unavailable or SQL not applied yet. */
export const FALLBACK_ROWS = [
  {
    id: "fallback-gorky",
    title: "Riverside plastic waste",
    location_name: "Gorky Park, Moscow",
    lat: 55.731,
    lng: 37.601,
    severity: "medium",
    reward_points: 240,
    category: "Plastic",
    scale: "small",
    bins_nearby: true,
    cleanup_by_hand: true,
    transit_accessible: true,
    min_participants: 1,
    coordination_status: "solo",
    created_at: new Date(Date.now() - 18 * 60000).toISOString(),
    status: "open"
  },
  {
    id: "fallback-patriarch",
    title: "Park bench litter zone",
    location_name: "Patriarch Ponds, Moscow",
    lat: 55.7642,
    lng: 37.5917,
    severity: "high",
    reward_points: 320,
    category: "Mixed",
    scale: "medium",
    bins_nearby: false,
    cleanup_by_hand: true,
    transit_accessible: true,
    min_participants: 5,
    coordination_status: "gathering",
    created_at: new Date(Date.now() - 42 * 60000).toISOString(),
    status: "open"
  },
  {
    id: "fallback-sparrow",
    title: "Embankment dump site",
    location_name: "Sparrow Hills, Moscow",
    lat: 55.7103,
    lng: 37.5593,
    severity: "high",
    reward_points: 480,
    category: "Mixed",
    scale: "large",
    bins_nearby: false,
    cleanup_by_hand: false,
    transit_accessible: false,
    min_participants: 10,
    coordination_status: "gathering",
    created_at: new Date(Date.now() - 120 * 60000).toISOString(),
    status: "open"
  }
];

export const PROFILE = {
  name: "Alice",
  level: "Level 4 - Local Cleaner",
  cleanups: 12,
  area: "3.8km",
  points: 2840,
  badges: ["Riverside", "Park Hero", "First Report", "Team Sprint"]
};

export const CAMPAIGN = {
  title: "Clean Northern Park",
  description: "Fund 14 open cleanup tasks around the riverside path and playground.",
  funded: 420,
  goal: 650
};

export const REPORT_CATEGORIES = ["Plastic", "Glass", "Mixed"];

export const REPORT_SCALES = ["small", "medium", "large"];
