/** Reputation ranks — highest achieved tier wins. */

export const RANKS = [
  {
    id: "nature_keeper",
    emoji: "🌳",
    minCleanups: 10
  },
  {
    id: "eco_hero",
    emoji: "🌍",
    minCleanups: 1
  },
  {
    id: "explorer",
    emoji: "🌿",
    minReportsApproved: 5
  },
  {
    id: "novice",
    emoji: "🌱",
    minReportsTotal: 1
  }
];

export function getReputationRank(member) {
  const reportsTotal = member.reports_total ?? 0;
  const reportsApproved = member.reports_approved ?? 0;
  const cleanupsApproved = member.cleanups_approved ?? 0;

  if (cleanupsApproved >= 10) return "nature_keeper";
  if (cleanupsApproved >= 1) return "eco_hero";
  if (reportsApproved >= 5) return "explorer";
  if (reportsTotal >= 1) return "novice";
  return "newcomer";
}

export function rankLabel(rankId, t) {
  const key = `rank_${rankId}`;
  return t(key);
}

export function rankHint(rankId, t) {
  const key = `rankHint_${rankId}`;
  return t(key);
}

export function rankEmoji(rankId) {
  if (rankId === "newcomer") return "✨";
  return RANKS.find((r) => r.id === rankId)?.emoji || "✨";
}

export function confirmedImpact(member) {
  return (member.reports_approved ?? 0) + (member.cleanups_approved ?? 0);
}

export function sortCommunityMembers(members, sortKey) {
  const list = [...members];
  list.sort((a, b) => {
    let av;
    let bv;
    switch (sortKey) {
      case "reports":
        av = a.reports_total ?? 0;
        bv = b.reports_total ?? 0;
        break;
      case "cleanups":
        av = a.cleanups_approved ?? 0;
        bv = b.cleanups_approved ?? 0;
        break;
      case "impact":
        av = confirmedImpact(a);
        bv = confirmedImpact(b);
        break;
      default:
        av = a.points ?? 0;
        bv = b.points ?? 0;
    }
    if (bv !== av) return bv - av;
    return (a.display_name || "").localeCompare(b.display_name || "");
  });
  return list;
}
