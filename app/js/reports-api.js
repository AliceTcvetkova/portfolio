import { getSupabase } from "./supabase-client.js";
import { MVP, formatLocationLabel } from "./mvp-settings.js";
import { uploadPhoto } from "./photos.js";

export async function createReport({
  userId,
  category,
  lat,
  lng,
  photoFile,
  locale,
  scale,
  binsNearby,
  cleanupByHand,
  transitAccessible
}) {
  const photoPath = await uploadPhoto(userId, "reports", photoFile);
  const taskScale = scale || "medium";
  const minParticipants = taskScale === "large" ? 10 : taskScale === "medium" ? 5 : 1;
  const coordinationStatus = minParticipants > 1 ? "gathering" : "solo";
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from("reports")
    .insert({
      user_id: userId,
      title: "Pollution report",
      location_name: formatLocationLabel(lat, lng, locale),
      lat,
      lng,
      category,
      severity: "medium",
      reward_points: MVP.rewardPoints,
      photo_path: photoPath,
      status: "pending",
      scale: taskScale,
      bins_nearby: binsNearby,
      cleanup_by_hand: cleanupByHand,
      transit_accessible: transitAccessible
    })
    .select("id")
    .single();
  if (error) throw error;

  const { error: taskError } = await supabase.from("tasks").insert({
    title: `${category} cleanup`,
    location_name: formatLocationLabel(lat, lng, locale),
    lat,
    lng,
    severity: "medium",
    reward_points: MVP.rewardPoints,
    category,
    status: "open",
    report_id: data.id,
    before_photo_path: photoPath,
    reporter_id: userId,
    scale: taskScale,
    bins_nearby: binsNearby,
    cleanup_by_hand: cleanupByHand,
    transit_accessible: transitAccessible,
    min_participants: minParticipants,
    coordination_status: coordinationStatus
  });
  if (taskError) console.warn("Task not created — run phase3b-task-reporter.sql", taskError);

  return data;
}

export async function createSubmission({ userId, taskId, beforePhotoPath, afterFile }) {
  if (!beforePhotoPath) throw new Error("Task has no before photo");
  const afterPath = await uploadPhoto(userId, "submissions/after", afterFile);
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from("submissions")
    .insert({
      user_id: userId,
      task_id: taskId,
      before_photo_path: beforePhotoPath,
      after_photo_path: afterPath,
      status: "pending"
    })
    .select("id")
    .single();
  if (error) throw error;
  return data;
}
