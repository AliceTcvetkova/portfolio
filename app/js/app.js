import { FALLBACK_ROWS, CAMPAIGN, REPORT_CATEGORIES, REPORT_SCALES } from "./data.js";
import { loadFigmaTokens, applyFigmaTokens, figmaScreenAsset } from "./figma.js";
import { DEV_MODE, MVP, appLocale, t, toggleLocale, formatLocationLabel, localizeLocationName, pilotCityShort } from "./mvp-settings.js";
import { getSupabase } from "./supabase-client.js";
import { loadTasksFromSupabase, normalizeTask, requestUserLocation, sortByDistance, filterPlayableTasks, getSeverityLabel, formatTaskReported } from "./tasks-api.js";
import { needsCoordination, scaleLabel, scaleHint, boolLabel, cleanupMethodLabel } from "./task-scale.js";
import {
  fetchTaskCoordination,
  joinTaskCoordination,
  requestForceTake,
  confirmForceTake,
  applyCoordinationToTask
} from "./coordination-api.js";
import { destroyMaps, mountLeafletMap } from "./leaflet-map.js";
import { getSession, loadProfile, signIn, signUp, signOut, formatAuthError, requestPasswordReset } from "./auth.js";
import { createReport, createSubmission } from "./reports-api.js";
import { loadCommunityLeaderboard, DEMO_COMMUNITY } from "./community-api.js";
import {
  getReputationRank,
  rankLabel,
  rankHint,
  rankEmoji,
  confirmedImpact,
  sortCommunityMembers
} from "./reputation.js";

const state = {
  screen: "onboarding",
  tab: "Map",
  selectedTaskId: null,
  reportCategory: REPORT_CATEGORIES[0],
  reportScale: "medium",
  reportBinsNearby: null,
  reportCleanupByHand: true,
  reportTransitAccessible: null,
  taskCoordination: {},
  myTasks: {},
  taskFilter: "all",
  proofSubmitting: false,
  onboardingDone: localStorage.getItem("cleanMapOnboarded") === "1",
  figmaOverlay: localStorage.getItem("cleanMapFigmaOverlay") === "1",
  userLocation: null,
  tasks: [],
  session: null,
  profile: null,
  authMode: "login",
  authReturn: "map",
  reportPhotoFile: null,
  reportPhotoUrl: null,
  reportLocation: null,
  proofAfterFile: null,
  proofAfterUrl: null,
  activity: { reports: [], submissions: [] },
  reportStats: { pending: 0, onMap: 0 },
  reportSubmitting: false,
  community: [],
  communityLoading: false,
  communitySort: "points",
  mapRefreshing: false
};

let figmaData = null;
let pullTouch = { active: false, startY: 0 };

const TAB_LABELS = {
  Map: "tabMap",
  Report: "tabReport",
  Tasks: "tabTasks",
  Community: "tabCommunity",
  Profile: "tabProfile"
};

const screens = {
  onboarding: { title: "Clean Map", subtitleKey: "screenOnboardingSubtitle", tab: "Home", hideTabs: true },
  map: { titleKey: "screenMapTitle", subtitleKey: "screenMapSubtitle", tab: "Map" },
  report: { titleKey: "screenReportTitle", subtitleKey: "screenReportSubtitle", tab: "Report" },
  "report-sent": { titleKey: "reportSentTitle", subtitleKey: "reportSentSubtitle", tab: "Report" },
  "tasks-list": { titleKey: "screenTasksListTitle", subtitleKey: "screenTasksListSubtitle", tab: "Tasks" },
  "task-accepted": { titleKey: "taskAddedTitle", subtitleKey: "taskAddedSubtitle", tab: "Tasks" },
  task: { titleKey: "screenTaskTitle", subtitleKey: "screenTaskSubtitle", tab: "Tasks" },
  proof: { titleKey: "screenProofTitle", subtitleKey: "screenProofSubtitle", tab: "Tasks" },
  "proof-sent": { titleKey: "proofSentTitle", subtitleKey: "proofSentSubtitle", tab: "Tasks" },
  community: { titleKey: "screenCommunityTitle", subtitleKey: "screenCommunitySubtitle", tab: "Community" },
  profile: { titleKey: "screenProfileTitle", subtitleKey: "screenProfileSubtitle", tab: "Profile" },
  sponsor: { titleKey: "screenSponsorTitle", subtitleKey: "screenSponsorSubtitle", tab: "Sponsor" }
};

const phone = document.getElementById("phone");
const toastEl = document.getElementById("toast");
const installBanner = document.getElementById("install-banner");
let deferredPrompt = null;
let toastTimer = null;

function myTasksStorageKey() {
  const userId = state.session?.user?.id;
  return userId ? `cleanMapMyTasks:${userId}` : null;
}

function legacyActiveTasksStorageKey() {
  const userId = state.session?.user?.id;
  return userId ? `cleanMapActiveTasks:${userId}` : null;
}

function syncMyTasksFromStorage() {
  const key = myTasksStorageKey();
  if (!key) {
    state.myTasks = {};
    return;
  }
  try {
    state.myTasks = JSON.parse(localStorage.getItem(key) || "{}");
  } catch (_) {
    state.myTasks = {};
  }
  const legacyKey = legacyActiveTasksStorageKey();
  if (legacyKey && Object.keys(state.myTasks).length === 0) {
    try {
      const legacyIds = JSON.parse(localStorage.getItem(legacyKey) || "[]");
      legacyIds.forEach((id) => {
        state.myTasks[id] = { status: "active" };
      });
      if (legacyIds.length) persistMyTasks();
    } catch (_) {
      /* ignore */
    }
  }
}

function persistMyTasks() {
  const key = myTasksStorageKey();
  if (!key) return;
  localStorage.setItem(key, JSON.stringify(state.myTasks));
}

function snapshotTaskMeta(task) {
  return {
    status: "active",
    title: task.title,
    location: task.location,
    reward: task.reward,
    severity: task.severity,
    scale: task.scale,
    minParticipants: task.minParticipants
  };
}

function getTaskMineStatus(taskId) {
  return state.myTasks[taskId]?.status || null;
}

function isActiveTask(taskId) {
  return getTaskMineStatus(taskId) === "active";
}

function isPendingReviewTask(taskId) {
  return getTaskMineStatus(taskId) === "pending_review";
}

function isMyTask(taskId) {
  return !!getTaskMineStatus(taskId);
}

function addActiveTask(task) {
  if (!task?.id || isMyTask(task.id)) return;
  state.myTasks[task.id] = snapshotTaskMeta(task);
  persistMyTasks();
}

function markTaskPendingReview(task) {
  if (!task?.id) return;
  const existing = state.myTasks[task.id] || snapshotTaskMeta(task);
  state.myTasks[task.id] = { ...existing, ...snapshotTaskMeta(task), status: "pending_review" };
  persistMyTasks();
}

function removeMyTask(taskId) {
  if (!taskId || !state.myTasks[taskId]) return;
  delete state.myTasks[taskId];
  persistMyTasks();
}

function myTaskToRow(taskId, meta) {
  return {
    id: taskId,
    title: meta.title || "—",
    location: meta.location || "—",
    reward: meta.reward ?? MVP.rewardPoints,
    severity: meta.severity || "medium",
    distance: "—",
    createdAt: null,
    mineStatus: meta.status
  };
}

function activeTaskCount() {
  return Object.values(state.myTasks).filter((meta) => meta.status === "active").length;
}

function getMyTaskRows() {
  return Object.entries(state.myTasks)
    .map(([id, meta]) => {
      const live = state.tasks.find((task) => task.id === id);
      if (live) return { ...live, mineStatus: meta.status };
      return myTaskToRow(id, meta);
    })
    .filter((row) => row.mineStatus === "active" || row.mineStatus === "pending_review");
}

function getFilteredTasks() {
  return state.taskFilter === "mine" ? getMyTaskRows() : state.tasks;
}

function pruneMyTasks() {
  Object.keys(state.myTasks).forEach((id) => {
    if (state.myTasks[id].status === "pending_review") return;
    if (!state.tasks.some((task) => task.id === id)) {
      delete state.myTasks[id];
    }
  });
  persistMyTasks();
}

function syncMyTasksWithSubmissions() {
  const submissions = state.activity.submissions || [];
  submissions.forEach((sub) => {
    const id = sub.task_id;
    if (!id) return;
    if (sub.status === "pending") {
      state.myTasks[id] = {
        status: "pending_review",
        title: sub.tasks?.title || state.myTasks[id]?.title || "—",
        location: sub.tasks?.location_name || state.myTasks[id]?.location || "—",
        reward: state.myTasks[id]?.reward ?? MVP.rewardPoints,
        severity: state.myTasks[id]?.severity || "medium"
      };
    } else if (sub.status === "approved") {
      delete state.myTasks[id];
    } else if (sub.status === "rejected" && state.tasks.some((task) => task.id === id)) {
      const prev = state.myTasks[id] || {};
      state.myTasks[id] = { ...prev, status: "active" };
    } else if (sub.status === "rejected") {
      delete state.myTasks[id];
    }
  });
  persistMyTasks();
}

function proofRewardMessage(reward) {
  return t("proofSentRewardHint").replace("{points}", String(reward ?? MVP.rewardPoints));
}

async function refreshTaskCoordination(taskId) {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task?.needsCoordination) return;
  const coord = await fetchTaskCoordination(taskId, task);
  state.taskCoordination[taskId] = coord;
  const idx = state.tasks.findIndex((item) => item.id === taskId);
  if (idx >= 0) {
    const updated = applyCoordinationToTask(state.tasks[idx], coord);
    state.tasks[idx] = updated;
    const userId = state.session?.user?.id;
    if (
      userId
      && updated.coordinationStatus === "ready"
      && isUserInCoord(updated, userId)
      && !isMyTask(taskId)
      && !isPendingReviewTask(taskId)
    ) {
      addActiveTask(updated);
    }
  }
}

async function refreshAllCoordination() {
  const tasks = state.tasks.filter((task) => task.needsCoordination);
  await Promise.all(tasks.map((task) => refreshTaskCoordination(task.id)));
}

function getTaskWithCoord(task) {
  if (!task) return task;
  const coord = state.taskCoordination[task.id];
  return coord ? applyCoordinationToTask(task, coord) : task;
}

function isUserInCoord(task, userId) {
  if (!userId || !task) return false;
  return (task.participantIds || []).includes(userId);
}

function renderBoolChipRow(field, value, label) {
  return `
    <p class="card__label" style="margin-top:14px">${label}</p>
    <div class="chip-row">
      <button type="button" class="chip${value === true ? " is-active" : ""}" data-report-bool="${field}" data-bool-value="true">${t("yes")}</button>
      <button type="button" class="chip${value === false ? " is-active" : ""}" data-report-bool="${field}" data-bool-value="false">${t("no")}</button>
    </div>`;
}

function renderTaskParams(task) {
  return `
    <div class="task-params card" style="margin-top:16px;padding:16px">
      <p class="card__label">${t("taskParamsTitle")}</p>
      <ul class="task-params__list">
        <li><span>${t("taskParamScale")}</span><strong>${scaleLabel(task.scale, t)}</strong><em>${scaleHint(task.scale, t)}</em></li>
        <li><span>${t("taskParamBins")}</span><strong>${boolLabel(task.binsNearby, t)}</strong></li>
        <li><span>${t("taskParamCleanup")}</span><strong>${cleanupMethodLabel(task.cleanupByHand, t)}</strong></li>
        <li><span>${t("taskParamTransit")}</span><strong>${boolLabel(task.transitAccessible, t)}</strong></li>
      </ul>
    </div>`;
}

function renderCoordinationPanel(task) {
  if (!task.needsCoordination) return "";
  const userId = state.session?.user?.id;
  const count = task.participantCount ?? 0;
  const min = task.minParticipants ?? 5;
  const joined = isUserInCoord(task, userId);
  const pct = Math.min(100, Math.round((count / min) * 100));
  const status = task.coordinationStatus;

  let actions = "";
  if (!joined && status !== "ready") {
    actions = `<button type="button" class="btn btn--primary btn--block" data-action="join-coordination">${t("joinCoordination")}</button>`;
  } else if (joined && status === "gathering") {
    actions = `
      <p class="coord-panel__wait">${t("coordWaiting")}</p>
      <button type="button" class="btn btn--secondary btn--block" data-action="force-take">${t("forceTakeAnyway")}</button>`;
  } else if (joined && status === "force_vote" && task.forceTake?.requested_by !== userId) {
    actions = `
      <p class="coord-panel__wait">${t("forceTakeVotePrompt")}</p>
      <div class="btn-row">
        <button type="button" class="btn btn--primary" data-action="confirm-force" data-confirm="true">${t("yes")}</button>
        <button type="button" class="btn btn--secondary" data-action="confirm-force" data-confirm="false">${t("no")}</button>
      </div>`;
  } else if (joined && status === "force_vote" && task.forceTake?.requested_by === userId) {
    actions = `<p class="coord-panel__wait">${t("forceTakeWaiting")}</p>`;
  } else if (status === "ready") {
    actions = `<p class="coord-panel__ready">${t("coordReady")}</p>`;
  }

  return `
    <div class="coord-panel card" style="margin-top:16px">
      <p class="card__label">${t("coordTitle")}</p>
      <p class="coord-panel__counter"><strong>${count}</strong> / ${min} ${t("coordPeople")}</p>
      <div class="coord-panel__bar"><div class="coord-panel__fill" style="width:${pct}%"></div></div>
      ${actions}
    </div>`;
}

function taskAcceptButton(task) {
  if (isPendingReviewTask(task.id)) return t("viewProofStatus");
  if (isActiveTask(task.id)) return t("continueProof");
  if (task.needsCoordination) {
    const userId = state.session?.user?.id;
    if (!isUserInCoord(task, userId)) return t("joinCoordination");
    if (task.coordinationStatus === "ready") return t("acceptTask");
    return t("coordJoined");
  }
  return t("acceptTask");
}

function taskAcceptDisabled(task) {
  if (!task.needsCoordination) return false;
  const userId = state.session?.user?.id;
  if (!isUserInCoord(task, userId)) return false;
  return task.coordinationStatus !== "ready";
}

function taskMineBadge(status) {
  if (status === "pending_review") return t("taskPendingReviewBadge");
  if (status === "active") return t("taskActiveBadge");
  return "";
}

function getTasks() {
  return state.tasks;
}

function selectedTask() {
  const tasks = getTasks();
  if (state.selectedTaskId) {
    const live = tasks.find((task) => task.id === state.selectedTaskId);
    if (live) return live;
    const meta = state.myTasks[state.selectedTaskId];
    if (meta) return myTaskToRow(state.selectedTaskId, meta);
  }
  return tasks[0] || null;
}

function mapSubtitle() {
  const tasks = getTasks();
  const locale = appLocale();
  if (!tasks.length) {
    return locale === "ru" ? `${t("noTasks")} · ${MVP.pilotCityRu}` : `${t("noTasks")} · ${MVP.pilotCity}`;
  }
  const nearest = tasks[0];
  if (locale === "ru") {
    return nearest.distanceKm != null
      ? `${tasks.length} задач · ближайшая ${nearest.distance}`
      : `${tasks.length} задач · ${MVP.pilotCityRu}`;
  }
  return nearest.distanceKm != null
    ? `${tasks.length} tasks · nearest ${nearest.distance}`
    : `${tasks.length} tasks in ${MVP.pilotCity}`;
}

function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("is-visible"), 2200);
}

function profileInitial() {
  const name = state.profile?.display_name || "U";
  return name.charAt(0).toUpperCase();
}

function requireAuth(returnScreen) {
  if (state.session) return true;
  state.authReturn = returnScreen || state.screen;
  state.authMode = "login";
  state.screen = "auth";
  showToast(t("needAuth"));
  render();
  return false;
}

function setPhotoFile(kind, file) {
  const urlKey = kind + "Url";
  const fileKey = kind + "File";
  if (state[urlKey]) URL.revokeObjectURL(state[urlKey]);
  state[fileKey] = file || null;
  state[urlKey] = file ? URL.createObjectURL(file) : null;
}

function reportLocationText() {
  const location = getReportLocation();
  if (!location) return t("chooseReportLocation");
  const { lat, lng } = location;
  return formatLocationLabel(lat, lng);
}

function getReportLocation() {
  return state.reportLocation || state.userLocation;
}

async function refreshAuth() {
  try {
    state.session = await getSession();
    if (state.session) {
      state.profile = await loadProfile(state.session.user.id);
    } else {
      state.profile = null;
    }
  } catch (err) {
    console.warn("auth refresh failed", err);
    state.session = null;
    state.profile = null;
  }
  syncMyTasksFromStorage();
}

function heroMapMarkup() {
  return `
    <div class="map-canvas">
      <div class="map-canvas__park" style="width:190px;height:170px;left:10px;top:30px"></div>
      <div class="map-canvas__forest" style="width:130px;height:100px;left:40px;top:210px"></div>
      <div class="map-canvas__river" style="width:96px;height:380px;right:-10px;top:-40px"></div>
    </div>
  `;
}

function mapContainer(options = {}) {
  const tall = options.tall ? " leaflet-map--tall" : "";
  const report = options.report ? " leaflet-map--report" : "";
  const fit = options.fit ? "1" : "0";
  return `<div class="leaflet-map${tall}${report}" data-leaflet-map data-map-fit="${fit}"></div>`;
}

function mountActiveMaps() {
  destroyMaps();
  const mapEl = phone.querySelector("[data-leaflet-map]");
  if (!mapEl) return;

  const task = selectedTask();
  const isReportMap = state.screen === "report";
  mountLeafletMap(mapEl, {
    tasks: isReportMap ? [] : getTasks(),
    userLocation: state.userLocation,
    selectedLocation: isReportMap ? getReportLocation() : null,
    pickable: isReportMap,
    fitTasks: mapEl.dataset.mapFit === "1",
    zoom: state.screen === "task" && task ? 15 : MVP.mapZoom,
    onTaskSelect: (taskId) => navigate("task", { taskId }),
    onLocationPick: (location) => {
      state.reportLocation = location;
      showToast(t("locationSelected"));
      render();
    }
  });
}

function statusLabel(status) {
  if (status === "approved") return t("statusApproved");
  if (status === "rejected") return t("statusRejected");
  return t("statusPending");
}

function reportStatusLabel(status) {
  if (status === "approved") return t("reportStatusOnMap");
  if (status === "rejected") return t("statusRejected");
  return t("reportStatusPending");
}

function statusClass(status) {
  if (status === "approved") return "activity-item__status--approved";
  if (status === "rejected") return "activity-item__status--rejected";
  return "activity-item__status--pending";
}

function formatActivityDate(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString(appLocale() === "ru" ? "ru-RU" : "en-GB", {
    day: "numeric",
    month: "short"
  });
}

async function loadActivity() {
  if (!state.session) {
    state.activity = { reports: [], submissions: [] };
    state.reportStats = { pending: 0, onMap: 0 };
    return;
  }
  try {
    const [activity, stats] = await Promise.all([
      loadUserActivity(state.session.user.id),
      loadReportStats(state.session.user.id)
    ]);
    state.activity = activity;
    state.reportStats = stats;
    syncMyTasksWithSubmissions();
  } catch (_) {
    state.activity = { reports: [], submissions: [] };
    state.reportStats = { pending: 0, onMap: 0 };
  }
}

function renderHeader(meta) {
  const locale = appLocale();
  const otherLocale = locale === "ru" ? "EN" : "RU";
  const title = meta.title || t(meta.titleKey);
  const subtitle = meta.subtitle || t(meta.subtitleKey);
  return `
    <header class="header">
      <div class="header__row">
        <div>
          <h1 class="header__title">${title}</h1>
          <p class="header__subtitle">${subtitle}</p>
        </div>
        <div class="header__actions">
          <button type="button" class="locale-toggle" data-action="toggle-locale" aria-label="Language">${otherLocale}</button>
          ${meta.tab === "Profile" || meta.tab === "Home" ? "" : `<div class="avatar" aria-hidden="true">${profileInitial()}</div>`}
        </div>
      </div>
    </header>
  `;
}

function renderTabBar(activeTab) {
  const tabs = ["Map", "Report", "Tasks", "Community", "Profile"];
  return `
    <nav class="tab-bar tab-bar--5" aria-label="Main navigation">
      ${tabs.map((label) => `
        <button type="button" class="tab-bar__item${activeTab === label || (activeTab === "Home" && label === "Map") || (activeTab === "Sponsor" && label === "Tasks") ? " is-active" : ""}" data-tab="${label}">
          <span class="tab-bar__icon"></span>
          <span>${t(TAB_LABELS[label])}</span>
        </button>
      `).join("")}
    </nav>
  `;
}

function renderOnboarding() {
  return `
    <section class="screen screen--no-tabs is-active" data-screen="onboarding">
      ${renderHeader(screens.onboarding)}
      <div class="screen__body">
        <div class="hero">
          <div class="hero__ring"></div>
          <div class="hero__map">${heroMapMarkup()}</div>
        </div>
        <div class="hero-copy">
          <h2>${t("onboardingTitle")}</h2>
          <p>${t("onboardingBody")}</p>
        </div>
        <div class="onboarding-actions">
          <button type="button" class="btn btn--primary btn--block" data-action="start">${t("startExploring")}</button>
        </div>
      </div>
    </section>
  `;
}

function renderMap() {
  const task = selectedTask();
  const locale = appLocale();
  return `
    <section class="screen is-active" data-screen="map">
      ${renderHeader({ ...screens.map, subtitle: mapSubtitle() })}
      <div class="screen__body screen__body--flush screen__body--scroll" data-pull-zone>
        <p class="pull-hint" data-pull-hint>${t("pullRefresh")}</p>
        <div style="padding:0 20px">
          <div class="map-wrap">
            ${mapContainer({ tall: true, fit: true })}
            <div class="search-field">${locale === "ru" ? "Парк, река, набережная…" : "Search park, river, beach..."}</div>
          </div>
        </div>
        ${task ? `
        <div class="sheet card">
          <p class="card__label">${t("nearestCleanup")}</p>
          <h2 class="card__title">${task.title}</h2>
          <p class="card__meta">${task.distance} · ${task.severity} · ${task.reward} pts</p>
          <div class="btn-row" style="margin-top:18px">
            <button type="button" class="btn btn--primary" data-action="open-task">${t("openTask")}</button>
            <button type="button" class="btn btn--secondary" data-action="go-report">${t("reportNew")}</button>
          </div>
        </div>` : ""}
      </div>
      ${renderTabBar("Map")}
    </section>
  `;
}

function renderAuth() {
  const locale = appLocale();
  const mode = state.authMode;
  const register = mode === "register";
  const forgot = mode === "forgot";
  const subtitle = forgot
    ? t("forgotSubtitle")
    : register
      ? (locale === "ru" ? "Email, имя и пароль" : "Email, name and password")
      : (locale === "ru" ? "Email и пароль" : "Email and password");

  const fields = forgot
    ? `
        <div class="auth-field">
          <label for="auth-email">${t("email")}</label>
          <input id="auth-email" name="email" type="email" autocomplete="email" inputmode="email" required>
        </div>
        <button type="button" class="btn btn--primary btn--block" data-action="auth-forgot-submit">${t("sendResetLink")}</button>
      `
    : register
      ? `
        <div class="auth-field">
          <label for="auth-email">${t("email")}</label>
          <input id="auth-email" name="email" type="email" autocomplete="email" inputmode="email" required>
        </div>
        <div class="auth-field">
          <label for="auth-username">${t("name")}</label>
          <input id="auth-username" name="username" autocomplete="username" autocapitalize="words" required minlength="2" maxlength="32">
        </div>
        <div class="auth-field">
          <label for="auth-password">${t("password")}</label>
          <input id="auth-password" name="password" type="password" autocomplete="new-password" required minlength="6">
        </div>
        <button type="button" class="btn btn--primary btn--block" data-action="auth-submit">${t("signUp")}</button>
      `
      : `
        <div class="auth-field">
          <label for="auth-email">${t("email")}</label>
          <input id="auth-email" name="email" type="text" autocomplete="username" inputmode="email" required>
          <p class="auth-login-hint">${t("loginHint")}</p>
        </div>
        <div class="auth-field">
          <label for="auth-password">${t("password")}</label>
          <input id="auth-password" name="password" type="password" autocomplete="current-password" required minlength="6">
        </div>
        <button type="button" class="btn btn--link" data-action="auth-forgot">${t("forgotPassword")}</button>
        <button type="button" class="btn btn--primary btn--block" data-action="auth-submit">${t("signIn")}</button>
      `;

  return `
    <section class="screen screen--no-tabs is-active" data-screen="auth">
      ${renderHeader({
        title: "Clean Map",
        subtitle: forgot ? t("forgotTitle") : subtitle,
        tab: "Home"
      })}
      <div class="screen__body">
        <div class="card">
          <form class="auth-form" data-auth-form>
            ${fields}
          </form>
          ${forgot ? `
            <button type="button" class="btn btn--secondary btn--block" style="margin-top:12px" data-action="auth-back">${t("backToSignIn")}</button>
          ` : `
            <p class="auth-toggle">
              ${register ? (locale === "ru" ? "Уже есть аккаунт?" : "Have an account?") : (locale === "ru" ? "Нет аккаунта?" : "No account?")}
              <button type="button" data-action="auth-toggle">${register ? t("signIn") : t("signUp")}</button>
            </p>
            <button type="button" class="btn btn--secondary btn--block" style="margin-top:12px" data-action="auth-skip">${locale === "ru" ? "Карта без входа" : "Browse map as guest"}</button>
          `}
        </div>
      </div>
    </section>
  `;
}

function renderReport() {
  const locale = appLocale();
  return `
    <section class="screen is-active" data-screen="report">
      ${renderHeader(screens.report)}
      <div class="screen__body">
        <label class="camera-preview camera-preview--live">
          <input type="file" accept="image/*" capture="environment" data-photo-input="report" hidden>
          ${state.reportPhotoUrl
            ? `<img src="${state.reportPhotoUrl}" alt="">`
            : `<div class="camera-preview__empty">
               <span class="camera-preview__icon" aria-hidden="true">
                 <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                   <path d="M4 7h3l2-3h6l2 3h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z"/>
                   <circle cx="12" cy="13" r="3.5"/>
                 </svg>
               </span>
               <span class="camera-preview__label">${t("addPhoto")}</span>
               <span class="camera-preview__hint">${t("photoBefore")}</span>
             </div>`}
        </label>
        <div class="card" style="margin-top:16px">
          <p class="card__label" style="color:var(--green-dark)">${t("reportMapLabel")}</p>
          <p class="card__meta" style="margin-top:8px">${t("reportMapHint")}</p>
          <div class="report-map-wrap" style="margin-top:14px">
            ${mapContainer({ report: true })}
          </div>
          <button type="button" class="btn btn--secondary btn--block" style="margin-top:12px" data-action="use-current-location">${t("useCurrentLocation")}</button>
          <h2 class="card__title">${reportLocationText()}</h2>
          <p class="card__label" style="margin-top:18px">${locale === "ru" ? "Категория" : "Pollution category"}</p>
          <div class="chip-row">
            ${REPORT_CATEGORIES.map((label) => `
              <button type="button" class="chip${state.reportCategory === label ? " is-active" : ""}" data-category="${label}">${label}</button>
            `).join("")}
          </div>
          <p class="card__label" style="margin-top:18px">${t("reportScaleLabel")}</p>
          <div class="chip-row">
            ${REPORT_SCALES.map((scale) => `
              <button type="button" class="chip${state.reportScale === scale ? " is-active" : ""}" data-report-scale="${scale}">${scaleLabel(scale, t)}</button>
            `).join("")}
          </div>
          <p class="card__meta">${scaleHint(state.reportScale, t)}</p>
          ${renderBoolChipRow("binsNearby", state.reportBinsNearby, t("reportBinsLabel"))}
          ${renderBoolChipRow("cleanupByHand", state.reportCleanupByHand, t("reportCleanupLabel"))}
          ${renderBoolChipRow("transitAccessible", state.reportTransitAccessible, t("reportTransitLabel"))}
          <button type="button" class="btn btn--primary btn--block" style="margin-top:18px" data-action="submit-report"${state.reportSubmitting ? " disabled" : ""}>${state.reportSubmitting ? t("reportSubmitting") : (locale === "ru" ? "Отправить репорт" : "Submit report")}</button>
        </div>
      </div>
      ${renderTabBar("Report")}
    </section>
  `;
}

function renderReportSent() {
  return `
    <section class="screen is-active" data-screen="report-sent">
      ${renderHeader(screens["report-sent"])}
      <div class="screen__body">
        <div class="success">
          <div class="success__glow"><div class="success__seal">✓</div></div>
          <p class="success__text">${t("reportSentBody")}</p>
        </div>
        <div class="card" style="margin-top:16px">
          <p class="card__label">${t("reportSentStatusLabel")}</p>
          <p class="card__title report-status report-status--pending">${t("reportStatusPending")}</p>
          <p class="card__meta">${t("reportSentProfileHint")}</p>
          <div class="btn-row" style="margin-top:18px">
            <button type="button" class="btn btn--primary" data-action="go-profile">${t("viewProfile")}</button>
            <button type="button" class="btn btn--secondary" data-action="next-task">${t("backToMap")}</button>
          </div>
        </div>
      </div>
      ${renderTabBar("Report")}
    </section>
  `;
}

function renderTasksList() {
  const tasks = getFilteredTasks();
  const locale = appLocale();
  return `
    <section class="screen is-active" data-screen="tasks-list">
      ${renderHeader(screens["tasks-list"])}
      <div class="screen__body screen__body--scroll">
        <div class="chip-row task-filter">
          <button type="button" class="chip${state.taskFilter === "all" ? " is-active" : ""}" data-task-filter="all">${t("tasksFilterAll")}</button>
          <button type="button" class="chip${state.taskFilter === "mine" ? " is-active" : ""}" data-task-filter="mine">${t("tasksFilterMine")}</button>
        </div>
        ${tasks.length
          ? tasks.map((task) => renderTaskListCard(task, locale)).join("")
          : `<p class="activity-empty">${state.taskFilter === "mine" ? t("noMyTasks") : t("noTasks")}</p>`}
      </div>
      ${renderTabBar("Tasks")}
    </section>
  `;
}

function renderTaskListCard(task, locale) {
  const row = getTaskWithCoord(task);
  const mineStatus = row.mineStatus || getTaskMineStatus(row.id);
  const badge = taskMineBadge(mineStatus);
  const badgeClass = mineStatus === "pending_review" ? " task-card__badge--pending" : "";
  const coordMeta = row.needsCoordination
    ? `<span class="task-card__coord">${row.participantCount ?? 0}/${row.minParticipants} ${t("coordPeopleShort")}</span>`
    : "";
  return `
    <button type="button" class="card task-card" data-task-id="${row.id}" style="margin-top:12px;width:100%;text-align:left">
      <div class="task-card__head">
        <p class="card__label severity--${row.severity}">${getSeverityLabel(row.severity, locale)} · ${scaleLabel(row.scale, t)}</p>
        ${badge ? `<span class="task-card__badge${badgeClass}">${badge}</span>` : ""}
      </div>
      <h2 class="card__title">${row.title}</h2>
      <p class="card__meta">${localizeLocationName(row.location, locale)} · ${row.distance}${row.reward != null ? ` · ${row.reward} pts` : ""}</p>
      ${coordMeta}
    </button>
  `;
}

function renderTaskAccepted() {
  const task = selectedTask();
  return `
    <section class="screen is-active" data-screen="task-accepted">
      ${renderHeader(screens["task-accepted"])}
      <div class="screen__body">
        <div class="success">
          <div class="success__glow"><div class="success__seal">✓</div></div>
          <p class="success__text">${t("taskAddedBody")}</p>
        </div>
        <div class="card" style="margin-top:16px">
          <p class="card__label">${t("taskAddedStatusLabel")}</p>
          <p class="card__title report-status report-status--pending">${t("taskActiveBadge")}</p>
          ${task ? `<p class="card__meta">${task.title}</p>` : ""}
          <div class="btn-row" style="margin-top:18px">
            <button type="button" class="btn btn--primary" data-action="view-my-tasks">${t("viewMyTasks")}</button>
            <button type="button" class="btn btn--secondary" data-action="continue-proof">${t("continueProof")}</button>
          </div>
        </div>
      </div>
      ${renderTabBar("Tasks")}
    </section>
  `;
}

function renderTask() {
  const task = getTaskWithCoord(selectedTask());
  if (!task) return renderMap();
  const locale = appLocale();
  const disabled = taskAcceptDisabled(task) ? " disabled" : "";
  return `
    <section class="screen is-active" data-screen="task">
      ${renderHeader({ ...screens.task, title: task.title, subtitle: `${task.reward} pts` })}
      <div class="screen__body screen__body--scroll">
        ${mapContainer({ fit: false })}
        <div class="card" style="margin-top:16px">
          <p class="card__label severity--${task.severity}">${getSeverityLabel(task.severity, locale)}</p>
          <h2 class="card__title">${task.title}</h2>
          <p class="card__meta">${localizeLocationName(task.location, locale)} · ${task.distance} · ${formatTaskReported(task.createdAt)}</p>
          <p class="card__label" style="margin-top:18px">${t("reward")}</p>
          <p class="card__title" style="font-size:17px;color:var(--green-dark)">${task.reward} ${t("rewardPoints")} + ${task.badge}</p>
          <p class="card__meta" style="margin-top:12px">${t("taskChecklist")}</p>
          <button type="button" class="btn btn--primary btn--block" style="margin-top:18px" data-action="accept-task"${disabled}>${taskAcceptButton(task)}</button>
        </div>
        ${renderTaskParams(task)}
        ${renderCoordinationPanel(task)}
      </div>
      ${renderTabBar("Tasks")}
    </section>
  `;
}

function renderProof() {
  const locale = appLocale();
  const task = selectedTask();
  const beforeUrl = task?.beforePhotoUrl;
  return `
    <section class="screen is-active" data-screen="proof">
      ${renderHeader(screens.proof)}
      <div class="screen__body">
        <p class="proof-hint">${locale === "ru" ? "Фото «до» от автора объявления · вы загружаете только «после»" : "Before photo from reporter · you upload after only"}</p>
        <div class="photo-grid">
          <div class="photo-card photo-card--before photo-card--readonly">
            <strong>${locale === "ru" ? "До" : "Before"}</strong>
            ${beforeUrl
              ? `<img class="photo-card__img" src="${beforeUrl}" alt="">`
              : `<span class="photo-card__empty">${t("noBeforePhoto")}</span>`}
          </div>
          <div class="photo-card photo-card--after">
            <strong>${locale === "ru" ? "После" : "After"}</strong>
            <label>
              <input type="file" accept="image/*" capture="environment" data-photo-input="proofAfter">
              ${state.proofAfterUrl
                ? `<img class="photo-card__img" src="${state.proofAfterUrl}" alt="">`
                : `<span class="photo-card__marker photo-card__marker--clean"></span>
                   <span class="photo-card__tap">${t("photoAfter")}</span>`}
            </label>
          </div>
        </div>
        <div class="card" style="margin-top:16px">
          <h2 class="card__title">${locale === "ru" ? "Чеклист" : "Proof checklist"}</h2>
          <ul class="checklist">
            <li><span class="checklist__mark"></span>${locale === "ru" ? "Та же локация" : "Same location"}</li>
            <li><span class="checklist__mark"></span>${locale === "ru" ? "Фото «после» с вашей камеры" : "Your after photo uploaded"}</li>
            <li><span class="checklist__mark"></span>${locale === "ru" ? "Мусор убран" : "Waste removed"}</li>
          </ul>
          <button type="button" class="btn btn--primary btn--block" style="margin-top:18px" data-action="send-proof"${!beforeUrl || state.proofSubmitting ? " disabled" : ""}>${state.proofSubmitting ? t("proofSubmitting") : (locale === "ru" ? "Отправить на проверку" : "Send for verification")}</button>
        </div>
      </div>
      ${renderTabBar("Tasks")}
    </section>
  `;
}

function renderProofSent() {
  const task = selectedTask();
  const reward = task?.reward ?? MVP.rewardPoints;
  return `
    <section class="screen is-active" data-screen="proof-sent">
      ${renderHeader(screens["proof-sent"])}
      <div class="screen__body">
        <div class="success">
          <div class="success__glow"><div class="success__seal">✓</div></div>
          <p class="success__text">${t("proofSentBody")}</p>
        </div>
        <div class="card" style="margin-top:16px">
          <p class="card__label">${t("proofSentStatusLabel")}</p>
          <p class="card__title report-status report-status--pending">${t("taskPendingReviewBadge")}</p>
          ${task ? `<p class="card__meta">${task.title}</p>` : ""}
          <p class="card__meta" style="margin-top:12px">${proofRewardMessage(reward)}</p>
          <div class="btn-row" style="margin-top:18px">
            <button type="button" class="btn btn--primary" data-action="view-my-tasks">${t("viewMyTasks")}</button>
            <button type="button" class="btn btn--secondary" data-action="next-task">${t("backToMap")}</button>
          </div>
        </div>
      </div>
      ${renderTabBar("Tasks")}
    </section>
  `;
}

function renderReportStatsSection() {
  const { pending, onMap } = state.reportStats;
  return `
    <div class="card" style="margin-top:16px">
      <h2 class="card__title">${t("yourReports")}</h2>
      <ul class="report-stats">
        <li><strong>${pending}</strong><span>${t("reportsPendingLabel")}</span></li>
        <li><strong>${onMap}</strong><span>${t("reportsOnMapLabel")}</span></li>
      </ul>
      ${renderReportActivityList()}
    </div>
  `;
}

function renderReportActivityList() {
  const { reports } = state.activity;
  const locale = appLocale();
  if (!reports.length) {
    return `<p class="activity-empty">${t("reportsEmpty")}</p>`;
  }
  const items = reports.map((item) => `
    <li class="activity-item">
      <div>
        <strong>${localizeLocationName(item.location_name, locale) || item.category}</strong>
        <span>${item.category}</span>
      </div>
      <span class="activity-item__status ${statusClass(item.status)}">${reportStatusLabel(item.status)}</span>
      <time>${formatActivityDate(item.created_at)}</time>
    </li>
  `).join("");
  return `<ul class="activity-list">${items}</ul>`;
}

function renderActivitySection() {
  const { submissions } = state.activity;
  if (!submissions.length) {
    return `<p class="activity-empty">${t("activityEmpty")}</p>`;
  }
  const locale = appLocale();
  const subItems = submissions.map((item) => `
    <li class="activity-item">
      <div>
        <strong>${t("activityCleanup")}</strong>
        <span>${item.tasks?.title || localizeLocationName(item.tasks?.location_name, locale) || "—"}</span>
      </div>
      <span class="activity-item__status ${statusClass(item.status)}">${statusLabel(item.status)}</span>
      <time>${formatActivityDate(item.created_at)}</time>
    </li>
  `).join("");
  return `<ul class="activity-list">${subItems}</ul>`;
}

function renderActiveTasksSection() {
  const count = activeTaskCount();
  return `
    <div class="card" style="margin-top:16px">
      <h2 class="card__title">${t("activeTasksTitle")}</h2>
      <p class="active-tasks-count"><strong>${count}</strong></p>
    </div>
  `;
}

function renderCommunityRankLegend() {
  const tiers = ["novice", "explorer", "nature_keeper", "eco_hero"];
  return `
    <div class="card community-ranks">
      <h2 class="card__title">${t("communityRanksTitle")}</h2>
      <ul class="community-ranks__list">
        ${tiers
          .map(
            (id) => `
          <li class="community-ranks__item">
            <span class="community-ranks__emoji">${rankEmoji(id)}</span>
            <div>
              <strong>${rankLabel(id, t)}</strong>
              <span>${rankHint(id, t)}</span>
            </div>
          </li>`
          )
          .join("")}
      </ul>
    </div>
  `;
}

function renderCommunityMember(member, position) {
  const rankId = getReputationRank(member);
  const isSelf = state.session?.user?.id === member.user_id;
  const impact = member.confirmed_impact ?? confirmedImpact(member);
  return `
    <li class="community-member${isSelf ? " community-member--self" : ""}">
      <span class="community-member__place">${position}</span>
      <div class="community-member__avatar" aria-hidden="true">${(member.display_name || "?").charAt(0).toUpperCase()}</div>
      <div class="community-member__body">
        <div class="community-member__head">
          <strong>${member.display_name}${isSelf ? ` · ${t("communityYou")}` : ""}</strong>
          <span class="community-member__rank">${rankEmoji(rankId)} ${rankLabel(rankId, t)}</span>
        </div>
        <p class="community-member__points">${member.points.toLocaleString()} ${t("points")}</p>
        <dl class="community-member__stats">
          <div><dt>${t("communitySortReports")}</dt><dd>${member.reports_total ?? 0}</dd></div>
          <div><dt>${t("communitySortCleanups")}</dt><dd>${member.cleanups_approved ?? 0}</dd></div>
          <div><dt>${t("communitySortImpact")}</dt><dd>${impact}</dd></div>
        </dl>
      </div>
    </li>
  `;
}

function getSortedCommunityMembers() {
  return sortCommunityMembers(state.community, state.communitySort);
}

function renderCommunity() {
  const members = getSortedCommunityMembers();
  const sorts = [
    { id: "points", label: t("communitySortPoints") },
    { id: "reports", label: t("communitySortReports") },
    { id: "cleanups", label: t("communitySortCleanups") },
    { id: "impact", label: t("communitySortImpact") }
  ];
  return `
    <section class="screen is-active" data-screen="community">
      ${renderHeader(screens.community)}
      <div class="screen__body screen__body--scroll">
        ${renderCommunityRankLegend()}
        <div class="chip-row community-sort" style="margin-top:16px">
          ${sorts
            .map(
              (sort) =>
                `<button type="button" class="chip${state.communitySort === sort.id ? " is-active" : ""}" data-community-sort="${sort.id}">${sort.label}</button>`
            )
            .join("")}
        </div>
        ${state.communityLoading
          ? `<p class="activity-empty">${t("communityLoading")}</p>`
          : members.length
            ? `<ol class="community-list">${members.map((m, i) => renderCommunityMember(m, i + 1)).join("")}</ol>`
            : `<p class="activity-empty">${t("communityEmpty")}</p>`}
      </div>
      ${renderTabBar("Community")}
    </section>
  `;
}

async function loadCommunity() {
  state.communityLoading = true;
  render();
  try {
    state.community = await loadCommunityLeaderboard();
    if (!state.community.length) state.community = DEMO_COMMUNITY;
  } catch (_) {
    state.community = DEMO_COMMUNITY;
  } finally {
    state.communityLoading = false;
  }
}

function renderProfile() {
  const name = state.profile?.display_name || t("guest");
  const points = state.profile?.points ?? 0;
  const cleanups = state.profile?.cleanups ?? 0;
  return `
    <section class="screen is-active" data-screen="profile">
      ${renderHeader(screens.profile)}
      <div class="screen__body screen__body--scroll">
        <div class="profile-head">
          <div class="avatar avatar--lg" aria-hidden="true">${name.charAt(0).toUpperCase()}</div>
          <div>
            <h2>${name}</h2>
            <p>${state.session ? t("member") : t("guest")}</p>
          </div>
        </div>
        <div class="card" style="margin-top:24px">
          <div class="stats-grid">
            <div><strong>${cleanups}</strong><span>${t("cleanups")}</span></div>
            <div><strong>${pilotCityShort()}</strong><span>${t("pilot")}</span></div>
            <div><strong>${points.toLocaleString()}</strong><span>${t("points")}</span></div>
          </div>
        </div>
        ${state.session ? `
          ${renderActiveTasksSection()}
          ${renderReportStatsSection()}
          <div class="card" style="margin-top:16px">
            <h2 class="card__title">${t("activityTitle")}</h2>
            ${renderActivitySection()}
          </div>
          <button type="button" class="btn btn--secondary btn--block" style="margin-top:16px" data-action="sign-out">${t("signOut")}</button>
        ` : `
          <button type="button" class="btn btn--primary btn--block" style="margin-top:16px" data-action="go-auth">${t("signIn")}</button>
        `}
      </div>
      ${renderTabBar("Profile")}
    </section>
  `;
}

function renderSponsor() {
  const progress = Math.round((CAMPAIGN.funded / CAMPAIGN.goal) * 100);
  return `
    <section class="screen is-active" data-screen="sponsor">
      ${renderHeader(screens.sponsor)}
      <div class="screen__body">
        ${mapContainer({ fit: true })}
        <div class="card" style="margin-top:16px">
          <p class="card__label">${t("sponsorCampaign")}</p>
          <h2 class="card__title">${CAMPAIGN.title}</h2>
          <p class="card__meta">${CAMPAIGN.description}</p>
          <div class="progress">
            <div class="progress__track"><div class="progress__fill" style="width:${progress}%"></div></div>
            <p class="progress__label">$${CAMPAIGN.funded} ${t("fundedOf")} $${CAMPAIGN.goal}</p>
          </div>
          <button type="button" class="btn btn--primary btn--block" style="margin-top:18px" data-action="fund">${t("fundCampaign")}</button>
        </div>
      </div>
      ${renderTabBar("Sponsor")}
    </section>
  `;
}

const renderers = {
  onboarding: renderOnboarding,
  auth: renderAuth,
  map: renderMap,
  report: renderReport,
  "report-sent": renderReportSent,
  "tasks-list": renderTasksList,
  "task-accepted": renderTaskAccepted,
  task: renderTask,
  proof: renderProof,
  "proof-sent": renderProofSent,
  community: renderCommunity,
  profile: renderProfile,
  sponsor: renderSponsor
};

async function navigate(screen, options = {}) {
  if (options.taskId) state.selectedTaskId = options.taskId;
  state.screen = screen;
  if (options.persistOnboarding && screen !== "onboarding") {
    localStorage.setItem("cleanMapOnboarded", "1");
    state.onboardingDone = true;
  }
  if (screen === "profile") await loadActivity();
  if (screen === "community") await loadCommunity();
  if (screen === "task" && state.selectedTaskId) {
    await refreshTaskCoordination(state.selectedTaskId);
  }
  render();
}

function resolveScreen() {
  if (!state.onboardingDone && state.screen === "onboarding") return "onboarding";
  if (!state.onboardingDone && state.screen === "map") return "onboarding";
  if (!state.session && ["report", "proof", "proof-sent"].includes(state.screen)) return "auth";
  return state.screen;
}

function render() {
  try {
    const initial = resolveScreen();
    const renderer = renderers[initial] || renderOnboarding;
    const figmaSrc = figmaData ? figmaScreenAsset(figmaData, initial) : null;
    document.body.classList.toggle("figma-overlay-on", state.figmaOverlay && !!figmaSrc);
    phone.innerHTML = `
      <div class="backdrop" aria-hidden="true">
        <div class="backdrop__wash backdrop__wash--dusk"></div>
        <div class="backdrop__wash backdrop__wash--hill-back"></div>
        <div class="backdrop__wash backdrop__wash--hill-front"></div>
        <div class="backdrop__moon"></div>
        <div class="backdrop__cloud backdrop__cloud--1"></div>
        <div class="backdrop__cloud backdrop__cloud--2"></div>
      </div>
      ${DEV_MODE && figmaData ? `<button type="button" class="figma-toggle" data-action="toggle-figma" aria-pressed="${state.figmaOverlay}">${state.figmaOverlay ? "Live UI" : "Figma ref"}</button>` : ""}
      ${state.figmaOverlay && figmaSrc ? `<img class="figma-ref" src="${figmaSrc}" alt="Figma reference for ${initial} screen">` : ""}
      ${renderer()}
    `;
    requestAnimationFrame(() => {
      try {
        mountActiveMaps();
      } catch (err) {
        console.warn("map mount failed", err);
      }
      setupPullRefresh();
    });
  } catch (err) {
    console.error("render failed", err);
    phone.innerHTML = `
      <section class="screen is-active">
        <div class="screen__body">
          <div class="card">
            <h2 class="card__title">${appLocale() === "ru" ? "Ошибка загрузки" : "Load error"}</h2>
            <p class="card__meta">${err.message || err}</p>
            <button type="button" class="btn btn--primary btn--block" style="margin-top:16px" onclick="location.reload()">${appLocale() === "ru" ? "Обновить" : "Reload"}</button>
          </div>
        </div>
      </section>
    `;
  }
}

async function refreshMapData() {
  if (state.mapRefreshing) return;
  state.mapRefreshing = true;
  showToast(t("refreshing"));
  await loadTasks();
  if (state.session) await refreshAuth();
  state.mapRefreshing = false;
  showToast(t("refreshed"));
  render();
}

function setupPullRefresh() {
  const zone = phone.querySelector("[data-pull-zone]");
  if (!zone) return;
  if (zone.dataset.pullReady) return;
  zone.dataset.pullReady = "1";
  const hint = zone.querySelector("[data-pull-hint]");

  zone.addEventListener("touchstart", (event) => {
    if (zone.scrollTop > 4) return;
    pullTouch.active = true;
    pullTouch.startY = event.touches[0].clientY;
  }, { passive: true });

  zone.addEventListener("touchmove", (event) => {
    if (!pullTouch.active) return;
    const delta = event.touches[0].clientY - pullTouch.startY;
    if (delta > 48 && zone.scrollTop <= 0) {
      hint?.classList.add("is-visible");
    } else {
      hint?.classList.remove("is-visible");
    }
  }, { passive: true });

  zone.addEventListener("touchend", () => {
    if (!pullTouch.active) return;
    const shouldRefresh = hint?.classList.contains("is-visible");
    pullTouch.active = false;
    hint?.classList.remove("is-visible");
    if (shouldRefresh) refreshMapData();
  });
}

function handleAction(action) {
  switch (action) {
    case "start":
      navigate("map", { persistOnboarding: true });
      break;
    case "open-task":
      navigate("task");
      break;
    case "go-report":
      if (requireAuth("report")) navigate("report");
      break;
    case "go-auth":
      state.authMode = "login";
      navigate("auth");
      break;
    case "auth-toggle":
      state.authMode = state.authMode === "register" ? "login" : "register";
      render();
      break;
    case "auth-forgot":
      state.authMode = "forgot";
      render();
      break;
    case "auth-back":
      state.authMode = "login";
      render();
      break;
    case "auth-forgot-submit":
      handleForgotPassword();
      break;
    case "auth-skip":
      navigate("map");
      break;
    case "auth-submit":
      handleAuthSubmit();
      break;
    case "sign-out":
      handleSignOut();
      break;
    case "submit-report":
      handleSubmitReport();
      break;
    case "use-current-location":
      useCurrentLocationForReport();
      break;
    case "accept-task":
      handleAcceptTask();
      break;
    case "join-coordination":
      handleJoinCoordination();
      break;
    case "force-take":
      handleForceTake();
      break;
    case "view-proof-status":
      navigate("proof-sent");
      break;
    case "view-my-tasks":
      state.taskFilter = "mine";
      navigate("tasks-list");
      break;
    case "continue-proof":
      navigate("proof");
      break;
    case "send-proof":
      handleSendProof();
      break;
    case "go-profile":
      navigate("profile");
      break;
    case "next-task":
      navigate("map");
      break;
    case "go-sponsor":
      navigate("sponsor");
      break;
    case "fund":
      showToast("Campaign funded · thank you!");
      break;
    case "toggle-locale":
      toggleLocale();
      setupInstallBanner();
      render();
      break;
    case "toggle-figma":
      state.figmaOverlay = !state.figmaOverlay;
      localStorage.setItem("cleanMapFigmaOverlay", state.figmaOverlay ? "1" : "0");
      render();
      break;
    default:
      break;
  }
}

async function handleAcceptTask() {
  if (!requireAuth("task")) return;
  const task = getTaskWithCoord(selectedTask());
  if (!task) return;
  if (task.reporterId && state.session?.user?.id === task.reporterId) {
    showToast(t("ownTask"));
    return;
  }
  if (isPendingReviewTask(task.id)) {
    navigate("proof-sent");
    return;
  }
  if (isActiveTask(task.id)) {
    navigate("proof");
    return;
  }
  if (task.needsCoordination) {
    if (!isUserInCoord(task, state.session.user.id)) {
      await handleJoinCoordination();
      return;
    }
    if (task.coordinationStatus !== "ready") {
      showToast(t("coordWaiting"));
      return;
    }
  }
  addActiveTask(task);
  state.selectedTaskId = task.id;
  navigate("task-accepted");
}

async function handleJoinCoordination() {
  if (!requireAuth("task")) return;
  const task = getTaskWithCoord(selectedTask());
  if (!task?.needsCoordination) return;
  const coord = await joinTaskCoordination(task.id, state.session.user.id, task);
  state.taskCoordination[task.id] = coord;
  const updated = applyCoordinationToTask(task, coord);
  const idx = state.tasks.findIndex((item) => item.id === task.id);
  if (idx >= 0) state.tasks[idx] = updated;
  if (coord.coordination_status === "ready") {
    addActiveTask(updated);
    state.selectedTaskId = task.id;
    showToast(t("coordReady"));
    navigate("task-accepted");
  } else {
    showToast(t("coordJoinedToast"));
    render();
  }
}

async function handleForceTake() {
  if (!requireAuth("task")) return;
  const task = getTaskWithCoord(selectedTask());
  if (!task) return;
  const coord = await requestForceTake(task.id, state.session.user.id, task);
  state.taskCoordination[task.id] = coord;
  const idx = state.tasks.findIndex((item) => item.id === task.id);
  if (idx >= 0) state.tasks[idx] = applyCoordinationToTask(state.tasks[idx], coord);
  if (coord.coordination_status === "ready") {
    addActiveTask(applyCoordinationToTask(task, coord));
    navigate("task-accepted");
  } else {
    showToast(t("forceTakeRequested"));
    render();
  }
}

async function handleConfirmForce(confirm) {
  if (!requireAuth("task")) return;
  const task = getTaskWithCoord(selectedTask());
  if (!task) return;
  const coord = await confirmForceTake(task.id, state.session.user.id, task, confirm);
  state.taskCoordination[task.id] = coord;
  const idx = state.tasks.findIndex((item) => item.id === task.id);
  if (idx >= 0) state.tasks[idx] = applyCoordinationToTask(state.tasks[idx], coord);
  if (coord.coordination_status === "ready") {
    addActiveTask(applyCoordinationToTask(task, coord));
    showToast(t("coordReady"));
    navigate("task-accepted");
  } else {
    showToast(confirm ? t("forceTakeConfirmed") : t("forceTakeRejected"));
    render();
  }
}

async function handleAuthSubmit() {
  const form = phone.querySelector("[data-auth-form]");
  if (!form) return;
  const password = form.password?.value;
  try {
    if (state.authMode === "register") {
      await signUp({
        email: form.email.value,
        displayName: form.username.value,
        password
      });
    } else {
      await signIn(form.email.value, password);
    }
    await refreshAuth();
    showToast(t("signedIn"));
    navigate(state.authReturn || "map");
  } catch (err) {
    showToast(formatAuthError(err));
  }
}

async function handleForgotPassword() {
  const form = phone.querySelector("[data-auth-form]");
  if (!form?.email) return;
  try {
    await requestPasswordReset(form.email.value);
    showToast(t("resetSent"));
    state.authMode = "login";
    render();
  } catch (err) {
    showToast(formatAuthError(err));
  }
}

async function handleSignOut() {
  await signOut();
  await refreshAuth();
  navigate("map");
}

async function handleSubmitReport() {
  if (!requireAuth("report")) return;
  if (state.reportSubmitting) return;
  if (!state.reportPhotoFile) {
    showToast(t("missingPhoto"));
    return;
  }
  if (!getReportLocation()) {
    state.userLocation = await requestUserLocation();
    if (state.userLocation) state.reportLocation = state.userLocation;
  }
  const reportLocation = getReportLocation();
  if (!reportLocation) {
    showToast(t("missingLocation"));
    return;
  }
  if (state.reportBinsNearby === null || state.reportTransitAccessible === null) {
    showToast(t("missingReportParams"));
    return;
  }
  state.reportSubmitting = true;
  render();
  try {
    await createReport({
      userId: state.session.user.id,
      category: state.reportCategory,
      lat: reportLocation.lat,
      lng: reportLocation.lng,
      photoFile: state.reportPhotoFile,
      locale: appLocale(),
      scale: state.reportScale,
      binsNearby: state.reportBinsNearby,
      cleanupByHand: state.reportCleanupByHand,
      transitAccessible: state.reportTransitAccessible
    });
    setPhotoFile("reportPhoto", null);
    state.reportLocation = null;
    state.reportScale = "medium";
    state.reportBinsNearby = null;
    state.reportCleanupByHand = true;
    state.reportTransitAccessible = null;
    await Promise.all([loadTasks(), loadActivity()]);
    navigate("report-sent");
  } catch (err) {
    showToast(err.message || String(err));
  } finally {
    state.reportSubmitting = false;
    render();
  }
}

async function useCurrentLocationForReport() {
  state.userLocation = await requestUserLocation();
  if (!state.userLocation) {
    showToast(t("missingGps"));
    return;
  }
  state.reportLocation = state.userLocation;
  showToast(t("locationSelected"));
  render();
}

async function handleSendProof() {
  if (!requireAuth("proof")) return;
  if (state.proofSubmitting) return;
  const task = selectedTask();
  if (!task) return;
  if (!task.beforePhotoPath) {
    showToast(t("noBeforePhoto"));
    return;
  }
  if (!state.proofAfterFile) {
    showToast(t("missingProof"));
    return;
  }
  state.proofSubmitting = true;
  render();
  try {
    await createSubmission({
      userId: state.session.user.id,
      taskId: task.id,
      beforePhotoPath: task.beforePhotoPath,
      afterFile: state.proofAfterFile
    });
    setPhotoFile("proofAfter", null);
    markTaskPendingReview(task);
    state.selectedTaskId = task.id;
    await Promise.all([loadTasks(), loadActivity()]);
    navigate("proof-sent");
  } catch (err) {
    if (err.code === "23505" || /duplicate/i.test(err.message || "")) {
      showToast(t("taskTaken"));
      markTaskPendingReview(task);
      state.selectedTaskId = task.id;
      await loadActivity();
      navigate("proof-sent");
    } else {
      showToast(err.message || String(err));
    }
  } finally {
    state.proofSubmitting = false;
    render();
  }
}

function handleTab(tab) {
  const routes = {
    Map: "map",
    Report: "report",
    Tasks: "tasks-list",
    Community: "community",
    Profile: "profile"
  };
  const target = routes[tab] || "map";
  if ((target === "report" || target === "proof" || target === "proof-sent") && !requireAuth(target)) {
    return;
  }
  if (target === "profile") {
    refreshAuth().then(() => navigate("profile"));
    return;
  }
  navigate(target);
}

phone.addEventListener("change", (event) => {
  const input = event.target.closest("[data-photo-input]");
  if (!input || !input.files || !input.files[0]) return;
  const kind = input.dataset.photoInput;
  if (kind === "report") setPhotoFile("reportPhoto", input.files[0]);
  if (kind === "proofAfter") setPhotoFile("proofAfter", input.files[0]);
  render();
});

phone.addEventListener("click", (event) => {
  const taskEl = event.target.closest("[data-task-id]");
  if (taskEl) {
    state.selectedTaskId = taskEl.dataset.taskId;
    let target = "task";
    if (isPendingReviewTask(state.selectedTaskId)) target = "proof-sent";
    else if (isActiveTask(state.selectedTaskId)) target = "proof";
    if ((target === "proof" || target === "proof-sent") && !requireAuth("proof")) return;
    navigate(target);
    return;
  }

  const filterEl = event.target.closest("[data-task-filter]");
  if (filterEl) {
    state.taskFilter = filterEl.dataset.taskFilter;
    render();
    return;
  }

  const communitySortEl = event.target.closest("[data-community-sort]");
  if (communitySortEl) {
    state.communitySort = communitySortEl.dataset.communitySort;
    render();
    return;
  }

  const actionEl = event.target.closest("[data-action]");
  if (actionEl) {
    const action = actionEl.dataset.action;
    if (action === "confirm-force") {
      handleConfirmForce(actionEl.dataset.confirm === "true");
      return;
    }
    handleAction(action);
    return;
  }

  const scaleEl = event.target.closest("[data-report-scale]");
  if (scaleEl) {
    state.reportScale = scaleEl.dataset.reportScale;
    render();
    return;
  }

  const boolEl = event.target.closest("[data-report-bool]");
  if (boolEl) {
    const val = boolEl.dataset.boolValue === "true";
    if (boolEl.dataset.reportBool === "binsNearby") state.reportBinsNearby = val;
    if (boolEl.dataset.reportBool === "cleanupByHand") state.reportCleanupByHand = val;
    if (boolEl.dataset.reportBool === "transitAccessible") state.reportTransitAccessible = val;
    render();
    return;
  }

  const tabEl = event.target.closest("[data-tab]");
  if (tabEl) {
    handleTab(tabEl.dataset.tab);
    return;
  }

  const categoryEl = event.target.closest("[data-category]");
  if (categoryEl) {
    state.reportCategory = categoryEl.dataset.category;
    render();
    return;
  }
});

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredPrompt = event;
  installBanner.classList.add("is-visible");
});

document.getElementById("install-btn").addEventListener("click", async () => {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  await deferredPrompt.userChoice;
  deferredPrompt = null;
  installBanner.classList.remove("is-visible");
});

document.getElementById("install-dismiss").addEventListener("click", () => {
  installBanner.classList.remove("is-visible");
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

function setupInstallBanner() {
  document.getElementById("install-text").textContent = t("installBanner");
  document.getElementById("install-btn").textContent = t("install");
  document.getElementById("install-dismiss").textContent = t("later");
}

async function loadTasks() {
  state.userLocation = await requestUserLocation();
  try {
    state.tasks = await loadTasksFromSupabase(getSupabase(), state.userLocation);
  } catch (_) {
    state.tasks = filterPlayableTasks(
      sortByDistance(FALLBACK_ROWS.map((row) => normalizeTask(row, state.userLocation)))
    );
  }
  if (!state.tasks.find((task) => task.id === state.selectedTaskId)) {
    state.selectedTaskId = state.tasks[0]?.id || null;
  }
  pruneMyTasks();
  await refreshAllCoordination();
}

async function init() {
  if (state.onboardingDone) state.screen = "map";
  render();

  try {
    setupInstallBanner();
  } catch (_) {}

  try {
    figmaData = await loadFigmaTokens();
    applyFigmaTokens(figmaData);
  } catch (_) {
    figmaData = null;
  }

  try {
    await Promise.race([
      refreshAuth(),
      new Promise((resolve) => setTimeout(resolve, 6000))
    ]);
  } catch (_) {}

  render();

  try {
    await Promise.race([
      loadTasks(),
      new Promise((resolve) => setTimeout(resolve, 12000))
    ]);
  } catch (_) {
    state.tasks = filterPlayableTasks(
      sortByDistance(FALLBACK_ROWS.map((row) => normalizeTask(row, state.userLocation)))
    );
  }
  render();
}

init().catch((err) => {
  console.error("init failed", err);
  if (phone) {
    phone.innerHTML = `
      <section class="screen is-active">
        <div class="screen__body">
          <div class="card">
            <h2 class="card__title">Load error</h2>
            <p class="card__meta">${err.message || err}</p>
            <button type="button" class="btn btn--primary btn--block" style="margin-top:16px" onclick="location.reload()">Reload</button>
          </div>
        </div>
      </section>
    `;
  }
});
