import { getSupabase } from "./supabase-client.js";
import { minParticipantsForScale } from "./task-scale.js";

const LOCAL_KEY = "cleanMapTaskCoord";

function readLocalCoord() {
  try {
    return JSON.parse(localStorage.getItem(LOCAL_KEY) || "{}");
  } catch (_) {
    return {};
  }
}

function writeLocalCoord(data) {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(data));
}

function buildCoordResponse(taskId, task, store) {
  const entry = store[taskId] || { participants: [], forceTake: null };
  const participants = entry.participants || [];
  const min = task.minParticipants ?? minParticipantsForScale(task.scale);
  let status = entry.status || "gathering";

  if (participants.length >= min) {
    status = "ready";
  } else if (entry.forceTake?.requestedBy) {
    const others = participants.filter((id) => id !== entry.forceTake.requestedBy);
    const votes = entry.forceTake.votes || {};
    const allAnswered = others.every((id) => votes[id] != null);
    const allYes = others.length > 0 && others.every((id) => votes[id] === true);
    if (allAnswered && allYes) status = "ready";
    else if (allAnswered && !allYes) {
      status = "gathering";
      entry.forceTake = null;
    } else status = "force_vote";
  } else {
    status = participants.length >= min ? "ready" : "gathering";
  }

  entry.status = status;
  store[taskId] = entry;

  return {
    participant_count: participants.length,
    min_participants: min,
    coordination_status: status,
    participant_ids: [...participants],
    force_take: entry.forceTake
      ? {
          requested_by: entry.forceTake.requestedBy,
          votes: { ...(entry.forceTake.votes || {}) }
        }
      : null
  };
}

function localJoin(taskId, userId, task) {
  const store = readLocalCoord();
  const entry = store[taskId] || { participants: [], forceTake: null };
  if (!entry.participants.includes(userId)) {
    entry.participants.push(userId);
  }
  store[taskId] = entry;
  writeLocalCoord(store);
  return buildCoordResponse(taskId, task, store);
}

function localRequestForce(taskId, userId, task) {
  const store = readLocalCoord();
  const entry = store[taskId] || { participants: [], forceTake: null };
  if (!entry.participants.includes(userId)) return buildCoordResponse(taskId, task, store);
  entry.forceTake = { requestedBy: userId, votes: {} };
  store[taskId] = entry;
  writeLocalCoord(store);
  return buildCoordResponse(taskId, task, store);
}

function localConfirmForce(taskId, userId, task, confirm) {
  const store = readLocalCoord();
  const entry = store[taskId] || { participants: [], forceTake: null };
  if (!entry.forceTake) return buildCoordResponse(taskId, task, store);
  entry.forceTake.votes[userId] = confirm;
  store[taskId] = entry;
  writeLocalCoord(store);
  return buildCoordResponse(taskId, task, store);
}

function localGet(taskId, task) {
  const store = readLocalCoord();
  return buildCoordResponse(taskId, task, store);
}

export async function fetchTaskCoordination(taskId, task) {
  const supabase = getSupabase();
  try {
    const { data, error } = await supabase.rpc("get_task_coordination", { p_task_id: taskId });
    if (!error && data) return data;
  } catch (_) {
    /* fallback */
  }
  return localGet(taskId, task);
}

export async function joinTaskCoordination(taskId, userId, task) {
  const supabase = getSupabase();
  try {
    const { data, error } = await supabase.rpc("join_task_coordination", {
      p_task_id: taskId
    });
    if (!error && data) return data;
  } catch (_) {
    /* fallback */
  }
  return localJoin(taskId, userId, task);
}

export async function requestForceTake(taskId, userId, task) {
  const supabase = getSupabase();
  try {
    const { data, error } = await supabase.rpc("request_force_take", { p_task_id: taskId });
    if (!error && data) return data;
  } catch (_) {
    /* fallback */
  }
  return localRequestForce(taskId, userId, task);
}

export async function confirmForceTake(taskId, userId, task, confirm) {
  const supabase = getSupabase();
  try {
    const { data, error } = await supabase.rpc("confirm_force_take", {
      p_task_id: taskId,
      p_confirm: confirm
    });
    if (!error && data) return data;
  } catch (_) {
    /* fallback */
  }
  return localConfirmForce(taskId, userId, task, confirm);
}

export function applyCoordinationToTask(task, coord) {
  if (!task || !coord) return task;
  return {
    ...task,
    participantCount: coord.participant_count ?? task.participantCount ?? 0,
    minParticipants: coord.min_participants ?? task.minParticipants,
    coordinationStatus: coord.coordination_status ?? task.coordinationStatus,
    participantIds: coord.participant_ids || task.participantIds || [],
    forceTake: coord.force_take ?? task.forceTake
  };
}
