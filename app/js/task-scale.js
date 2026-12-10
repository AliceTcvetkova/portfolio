/** Pollution territory scale and coordination thresholds. */

export const SCALE_OPTIONS = ["small", "medium", "large"];

export function minParticipantsForScale(scale) {
  if (scale === "large") return 10;
  if (scale === "medium") return 5;
  return 1;
}

export function needsCoordination(scale) {
  return scale === "medium" || scale === "large";
}

export function scaleLabel(scale, t) {
  return t(`scale_${scale || "small"}`);
}

export function scaleHint(scale, t) {
  return t(`scaleHint_${scale || "small"}`);
}

export function boolLabel(value, t) {
  if (value === true) return t("yes");
  if (value === false) return t("no");
  return t("unknown");
}

export function cleanupMethodLabel(byHand, t) {
  if (byHand === false) return t("cleanupNeedsEquipment");
  if (byHand === true) return t("cleanupByHand");
  return t("unknown");
}
