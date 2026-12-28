import { setupUpdates } from "./updates.js";
import { createEditMedia } from "./edit-media.js";
import { createCompletionSound } from "./completion-sound.js";
import { createI2iMedia } from "./i2i-media.js";
import { createPostMedia, usesPostSeed, postUpscaler, optimizeNote } from "./post-media.js";
import { setupSoundtrack } from "./soundtrack.js";
import { createVideoMedia } from "./video-media.js";
import { videoEnhanceSetting, videoEnhanceFields, videoPresetSettings } from "./video-size.js";
import { setupVideoTemplates } from "./video-templates.js";
import { createVideoDirector } from "./video-director.js";
import { setupSequenceBuilder } from "./sequence-builder.js";
import { setupSizePicker } from "./size-picker.js";
import { loraWords, pickLora, setupLoraPicker, setNormalizeLoraNames } from "./lora-picker.js";
import { readMediaSettings } from "./media-settings.js";
import { createPrunaMedia } from "./pruna-media.js";
import { createCharacterMedia } from "./character-media.js";
import { PHOTO_REMIX_MEGAPIXELS } from "./character-size.js";
import { createCharacterProfiles } from "./character-profiles.js";
import { createSwapProfiles, createSwapReferences } from "./character-swap.js";
import { createVideoEdit } from "./video-edit.js";
import { setDraftMediaPersistence } from "./draft-media.js";
import { draftSettings, loadWorkspaceState, persistedQueueJob } from "./workspace-state.js";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const inspectorContent = $(".inspector-content");
const inspectorNav = $(".inspector-nav");
const inspectorButtons = $$("[data-inspector-target]");
const inspectorPanels = $$("[data-inspector-panel]");
const characterTab = $("#inspector-tab-character");
const inspectorSelection = new Map();
const workflowNav = $(".header-nav");
const workflowLinks = [...workflowNav.querySelectorAll("a")];
const workflowContent = [$("#compose-workspace"), $("#workflow-inspector")];
const workflowGrid = $(".studio-grid");
const workspaceShell = $(".workspace");
const startupCover = $("#startup-cover");
const startupCoverRetry = $("#startup-cover-retry");
let workspaceState;
while (!workspaceState) {
  try {
    workspaceState = await loadWorkspaceState(() => error("Could not save your workspace. Arcshift will retry with your next change."));
  } catch {
    showStartupCover("error", "Could not load your workspace. Check Arcshift and try again.");
    await new Promise((resolve) => startupCoverRetry.addEventListener("click", resolve, { once: true }));
    showStartupCover("opening", "Opening Arcshift…");
  }
}
const workspaceEvents = new BroadcastChannel("arcshift-workspace");
const workspaceModelCover = $("#workspace-model-cover");
const workspaceModelButton = $("#workspace-model-setup");
const generateButton = $("#generate"), generateIcon = $("#generate-icon"), generateLabel = $("#generate-label");
let workspaceTransition;
const workflowSelect = $("#workflow-select");
const workspaceTitle = $("#workspace-title");
const queueAutoApprove = $("#queue-auto-approve");
const queueAutoApproveControl = $("#queue-auto-approve-control");
const queueHistory = $("#queue-history");
const queueHistoryList = $("#queue-history-list");
const queueHistoryMessage = $("#queue-history-message");
const savedImageRows = new WeakMap();
const compareToggle = $("#compare-toggle");
let titleMotion;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const glassCueMotion = matchMedia("(prefers-reduced-motion: no-preference) and (forced-colors: none)");
const skipMotion = () => reducedMotion.matches || document.documentElement.hasAttribute("data-reduce-animations");
const promptToggle = $("#expand-prompt");
const editInputs = $(".edit-inputs");
const postMediaType = $("#post-media-type");
const STORAGE = "workflow-studio.krea2.";
const AUTO_APPROVE_KEY = "autoApproveImages";
const COMPARE_KEY = "compareEdits";
const LAST_WORKSPACE_KEY = "lastUsedWorkspace";
const CHARACTER_PRESET_KEYS = [
  "character_trigger", "character_info", "identity_mode", "output_style", "prompt_detail", "additional_instructions",
  "ignore_character_appearance", "appearance_override", "ignore_character_clothing", "clothing_override",
  "ignore_character_pose", "pose_override", "ignore_background", "background_override",
];
const WORKSPACES = [
  { id: "generation", task: "generation", panel: "generation", hash: "#image-generation", workflow: "krea2", name: "Krea 2" },
  { id: "h3-generation", task: "generation", panel: "pruna", hash: "#image-generation-h3", workflow: "h3-image", name: "MiniMax H3 Image", mode: "t2i" },
  { id: "edit", task: "edit", panel: "edit", hash: "#image-edit", workflow: "klein", name: "Klein 9B" },
  { id: "h3-edit", task: "edit", panel: "pruna", hash: "#image-edit-h3", workflow: "h3-image", name: "MiniMax H3 Image", mode: "edit" },
  { id: "qwen-edit", task: "edit", panel: "qwen", hash: "#image-edit-qwen", workflow: "qwen-image-2.1", name: "Qwen Image 2.1" },
  { id: "i2i", task: "i2i", panel: "i2i", hash: "#image-2-image", name: "Krea 2" },
  { id: "character", task: "character", panel: "character", hash: "#character", name: "Krea 2" },
  { id: "character-swap", task: "character", panel: "character-swap", hash: "#character-swap", name: "MiniMax H3 Image" },
  { id: "video", task: "video", panel: "video", hash: "#video-generation", name: "MiniMax H3" },
  { id: "video-edit", task: "video-edit", panel: "video-edit", hash: "#video-edit", name: "MiniMax H3" },
  { id: "post", task: "post", panel: "post", hash: "#post-processing", name: "Image & Video" },
];
const legacyH3Routes = ["#minimax-h3-image", "#pruna-h3"];
let startupWorkspace = "generation";
let visibleWorkspaces = [...new Set(WORKSPACES.map(({ task }) => task))];
let desktopNotifications = false;
let generateShortcut = false;
let simplifyQueue = false;
const initialImages = read("savedImages", "generation");
let savedImages = Array.isArray(initialImages) ? initialImages : [];
let savedImagesVersion = 0;
function preferredWorkspace(task) {
  const last = read("lastWorkspace", task);
  return WORKSPACES.find((item) => item.task === task && item.id === last) || WORKSPACES.find((item) => item.task === task);
}
function legacyH3Workspace() {
  const mode = read("lastMode", "pruna") ?? read("settings", "pruna")?.mode;
  return WORKSPACES.find((item) => item.panel === "pruna" && item.mode === (mode === "edit" ? "edit" : "t2i"));
}
function workspaceForRoute(hash = location.hash) {
  if (legacyH3Routes.includes(hash)) return legacyH3Workspace();
  if (hash) return WORKSPACES.find((item) => item.hash === hash) || WORKSPACES[0];
  if (startupWorkspace === "last") {
    const last = read(LAST_WORKSPACE_KEY, "generation");
    const target = WORKSPACES.find((item) => item.id === last && visibleWorkspaces.includes(item.task));
    if (target) return target;
  }
  return preferredWorkspace(visibleWorkspaces.includes(startupWorkspace) ? startupWorkspace : visibleWorkspaces[0]);
}
function rememberWorkspace(current) {
  if (!location.hash || legacyH3Routes.includes(location.hash)) history.replaceState(history.state, "", current.hash);
  store(LAST_WORKSPACE_KEY, current.id, "generation");
  if (current.workflow || current.task === "character") store("lastWorkspace", current.id, current.task);
  if (current.panel === "pruna") store("lastMode", current.mode, "pruna");
}
let workspace = workspaceForRoute();
let panel = workspace.panel;
const isMaskWorkspace = () => panel === "edit" || panel === "qwen";
const isImageEnhanceWorkspace = () => panel === "generation" || isMaskWorkspace();
let inheritedPrompt;
let rememberPrompts = true, rememberMedia = true;
const profileSettings = new Map();
const pinnedPrompts = new Map();
let editMedia;
let i2iMedia;
let characterMedia;
let characterProfiles;
let swapMedia, swapProfiles, swapReferences;
let postMedia;
let videoMedia, videoTemplates, videoEdit;
let prunaMedia, qwenMedia;
let refmodMedia, creatingRefmod = false;
const queueFailures = new Set(["failed", "missing"]);
const terminal = new Set(["saved", "discarded", "canceled", ...queueFailures]);
const visibleQueueJob = (entry) => !terminal.has(entry.state?.status) || queueFailures.has(entry.state?.status);
let bootstrap;
let autoApprovalSupported = false;
let bootstrapVersion = 0;
let startupPoll;
let retryStartupConnection;
let settings;
let savedPresets = {};
let pendingPresets = Promise.resolve();
const loraPresetScope = () => panel === "character" ? "character-remix" : panel === "video-edit" ? "video" : panel;
const loraPresets = () => savedPresets[loraPresetScope()] || [];
const loraStackLimit = () => workspace.task === "character" ? 63 : 64;
const videoSettingsPresets = () => savedPresets["video-settings"] || [];
const characterPresets = () => savedPresets.character || [];
let loraPresetName = workspaceLoraPreset();
let characterPresetName = read("characterPreset") || "";
let presetKind = "lora";
const savedJobs = read("jobs");
const legacyJob = read("job");
let savedQueue = new Map((Array.isArray(savedJobs) ? savedJobs : [])
  .filter((entry) => entry && typeof entry.id === "string")
  .map((entry) => [entry.id, JSON.stringify(entry)]));
const jobs = (Array.isArray(savedJobs) ? savedJobs : legacyJob ? [legacyJob] : [])
  .filter((item) => item && typeof item.id === "string" && /^[\w-]{1,100}$/.test(item.id) && visibleQueueJob(item))
  .map((item) => {
    const label = item.panel === "post" && typeof item.label === "string"
      ? item.label.replace(/^(Image · [^·]*)Amateur Photo Finish/, "$1Photo Finish") : item.label;
    return { ...item, label, state: item.state || { status: "queued" }, cancelRequested: item.cancelRequested || item.canceled || false, canceling: false };
  });
let job = jobs.find((item) => item.id === read("selectedJob"))
  || jobs.find((item) => !terminal.has(item.state.status)) || jobs[0] || null;
let approval = null;
let jobState = "idle";
let starting = false;
let queueFeedbackTimer;
let deciding = false;
let sendingPreview = false;
let continuationSource;
const continueVideo = $("#continue-video");
let lastContinuableVideo = read("lastContinuableVideo", "video");
let animatingJob;
let videoModelDiscovery, imageModelDiscovery, characterModelDiscovery;
const isTemperatureNumber = (element) => element.type === "number" && ["lm.temperature", "enhanceTemperature"].includes(element.dataset.setting);
let pollTimer;
let queueSaveTimer;
let polling = false;
let previewUrl = "";
let shuttingDown = false, stopped = false, elapsedTimer;

function read(key, workspaceId) {
  return workspaceState.read(storageKey(key, workspaceId));
}
function storageKey(key, workspaceId = workspace.id) {
  if (["jobs", "job", "selectedJob", "savedImages", "soundEnabled", AUTO_APPROVE_KEY, COMPARE_KEY].includes(key)) return STORAGE + key;
  const namespace = { edit: "klein", "h3-generation": "pruna.generation", "h3-edit": "pruna.edit" }[workspaceId] || workspaceId;
  return `workflow-studio.${namespace === "generation" ? "krea2" : namespace}.${key}`;
}
function store(key, value, workspaceId) {
  if (key === "settings" && continuationSource && value === settings) return;
  if (key === "settings" && value) value = draftSettings(value, rememberPrompts, rememberMedia);
  workspaceState.set(storageKey(key, workspaceId), value);
}
function setGenerateShortcut(enabled) {
  generateShortcut = enabled;
  $("#generate-shortcut-hint").hidden = !enabled;
  if (enabled) generateButton.setAttribute("aria-keyshortcuts", "Control+Enter Meta+Enter");
  else generateButton.removeAttribute("aria-keyshortcuts");
}
async function setDraftPreferences(changes, saveSession) {
  const promptsChanged = changes.rememberPrompts !== undefined && changes.rememberPrompts !== rememberPrompts;
  const mediaChanged = changes.rememberMedia !== undefined && changes.rememberMedia !== rememberMedia;
  if (!promptsChanged && !mediaChanged) return;
  rememberPrompts = changes.rememberPrompts ?? rememberPrompts;
  rememberMedia = changes.rememberMedia ?? rememberMedia;
  if (!rememberPrompts || !rememberMedia) {
    for (const id of [...WORKSPACES.map(({ id }) => id), "pruna"]) {
      const key = storageKey("settings", id);
      const saved = workspaceState.read(key);
      if (saved) workspaceState.set(key, draftSettings(saved, rememberPrompts, rememberMedia), false);
    }
  }
  if (saveSession && ((promptsChanged && rememberPrompts) || (mediaChanged && rememberMedia))) {
    for (const [id, profile] of profileSettings) store("settings", profile, id);
  }
  if (promptsChanged && !rememberPrompts) {
    for (const entry of jobs) delete entry.settings;
    for (const reuse of $$("#queue-list .queue-history-reuse")) reuse.remove();
    savedImages = [];
    renderSavedImages();
    void refreshSavedImages();
  }
  await setDraftMediaPersistence(rememberMedia, rememberMedia && mediaChanged && saveSession);
}
function workspaceLoraPreset() {
  return read("loraPreset") ?? (panel === "pruna" ? read("loraPreset", "pruna") : null) ?? "";
}
const soundToggle = $("#completion-sound");
soundToggle.checked = read("soundEnabled") === true;
const completionSound = createCompletionSound(() => soundToggle.checked);
soundToggle.addEventListener("change", () => void applyPreferences({ soundEnabled: soundToggle.checked }, true).catch(() => {}));
for (const name of ["pointerdown", "keydown"]) document.addEventListener(name, () => completionSound.unlock(), { capture: true });
function get(path, profile = settings) { return path.split(".").reduce((object, key) => object?.[key], profile); }
function set(path, value) {
  const keys = path.split(".");
  const last = keys.pop();
  keys.reduce((object, key) => object[key], settings)[last] = value;
}
function restore(defaults, saved) {
  const result = structuredClone(defaults);
  if (!saved || typeof saved !== "object") return result;
  for (const key of Object.keys(defaults)) {
    const value = saved[key];
    if (Array.isArray(defaults[key])) {
      if (Array.isArray(value) && value.every((item) => item && typeof item.name === "string" && typeof item.enabled === "boolean" && typeof item.strength === "number")) {
        result[key] = value.map((item) => ({ name: item.name, enabled: item.enabled, strength: item.strength, strengthClip: item.strengthClip ?? null }));
      }
    } else if (defaults[key] && typeof defaults[key] === "object") {
      result[key] = restore(defaults[key], value);
    } else if (typeof value === typeof defaults[key]) result[key] = value;
  }
  return result;
}

function restoreProfile(defaults, saved) {
  const profile = restore(defaults, saved);
  if (typeof defaults.photoRemixMP === "string" && !PHOTO_REMIX_MEGAPIXELS.includes(profile.photoRemixMP)) {
    profile.photoRemixMP = defaults.photoRemixMP;
  }
  if (typeof defaults.refmod === "string") {
    profile.refmodEnabled = typeof saved?.refmodEnabled === "boolean" ? saved.refmodEnabled : Boolean(profile.refmod);
  }
  const legacyEffect = saved?.post?.operation;
  if (profile.post?.effects && !saved?.post?.effects && Object.hasOwn(profile.post.effects, legacyEffect)) {
    for (const effect of Object.keys(profile.post.effects)) profile.post.effects[effect] = effect === legacyEffect;
  }
  if (profile.post?.look === "Twitter repost") profile.post.look = "Social Media Repost";
  return profile;
}

function restoreWorkspace(workspace, defaults, prompt) {
  const saved = read("settings", workspace.id);
  const legacy = workspace.panel === "pruna" ? read("settings", "pruna") : null;
  const profile = restoreProfile(defaults, saved || legacy);
  if (workspace.panel === "video-edit" && rememberPrompts && saved?.modeDrafts) {
    profile.modeDrafts = {};
    for (const { value } of $("#ve-mode").options) {
      const draft = saved.modeDrafts[value];
      if (draft) profile.modeDrafts[value] = restore({ prompt: "", target: "" }, draft);
    }
  }
  if (workspace.panel === "video" && defaults.lowVram === false) profile.lowVram = false;
  if (!rememberPrompts) {
    if (profile.post) profile.post.audioDescription = "";
    for (const field of ["prompt", "negative", "target"]) if (typeof profile[field] === "string") profile[field] = "";
  }
  if (!saved && (!legacy || (legacy.mode ?? "t2i") !== workspace.mode) && workspace.workflow) {
    profile.prompt = prompt ?? (rememberPrompts ? defaults.prompt : "");
  }
  if (workspace.mode) profile.mode = workspace.mode;
  if (!saved && workspace.workflow) store("settings", profile, workspace.id);
  return profile;
}

async function api(path, data, timeout = 40_000) {
  if (stopped) { const failure = new Error("Arcshift is shut down."); failure.status = 410; throw failure; }
  const response = await fetch(path, {
    method: data === undefined ? "GET" : "POST",
    headers: data === undefined ? {} : { "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: AbortSignal.timeout(timeout),
  });
  const result = await response.json();
  if (!response.ok) { const failure = new Error(result.error || "Could not complete the operation."); failure.status = response.status; throw failure; }
  return result;
}

function requestPresets(data) {
  const request = pendingPresets.then(async () => {
    savedPresets = await api("/api/presets", data);
  });
  pendingPresets = request.catch(() => {});
  return request;
}

function error(message = "", target = "#form-error") {
  $(target).textContent = message;
  $(target).hidden = !message;
}
function saveSettings() {
  store("settings", settings);
  if (panel !== "post") syncLoraPreset();
  if (!characterTab.hidden) syncCharacterPreset();
  if (get(finishPath())) syncFinishPreset();
}
function saveJobs() {
  const next = new Map();
  const add = [], update = [];
  for (const job of jobs) {
    if (!visibleQueueJob(job)) continue;
    const entry = persistedQueueJob(job, rememberPrompts);
    const serialized = JSON.stringify(entry);
    next.set(entry.id, serialized);
    if (!savedQueue.has(entry.id)) add.push(entry);
    else if (savedQueue.get(entry.id) !== serialized) update.push(entry);
  }
  const remove = [...savedQueue.keys()].filter((id) => !next.has(id));
  if (add.length || update.length || remove.length) workspaceState.updateJobs({ add, update, remove });
  savedQueue = next;
  store("selectedJob", job && next.has(job.id) ? job.id : null);
}

function progressPercent({ step, steps }) {
  return Number.isFinite(step) && Number.isFinite(steps) && steps > 0
    ? Math.max(0, Math.min(100, 100 * step / steps)) : null;
}

function reviewPhase(entry) {
  if (!entry || terminal.has(entry.state.status) || entry.canceling || entry.cancelRequested) return "";
  if (entry.autoApprove && entry.state.status === "running" && String(entry.state.node) === "69") return "saving";
  return entry.reviewDecision === "accept" ? "saving" : entry.reviewDecision === "deny" ? "discarding" : "";
}

function renderTabTitle() {
  let status = "";
  if (jobs.some((entry) => entry.state.status === "approval" && !entry.cancelRequested && !reviewPhase(entry))) {
    status = "READY";
  } else {
    const running = jobs.find((entry) => entry.state.status === "running" && !entry.cancelRequested && !entry.generationFinished && !reviewPhase(entry));
    if (running) {
      const percent = progressPercent(running.state);
      status = percent === null ? "WORKING" : `${Math.floor(percent)}%`;
    }
  }
  const title = `${status ? `${status} · ` : ""}${workspaceTitle.textContent} · Arcshift`;
  if (document.title !== title) document.title = title;
}

const queueWorkflows = {
  generation: ["Image Generation", "image"],
  edit: ["Image Edit", "edit"],
  i2i: ["Image 2 Image", "reference"],
  character: ["Character", "person"],
  pruna: ["MiniMax H3 Image", "image"],
  video: ["Video Generation", "video"],
  "video-edit": ["Video Edit", "edit"],
  post: ["Post Processing", "tune"],
};

function queuedWorkspace(entry) {
  return WORKSPACES.find((item) => item.id === entry?.workspaceId);
}

function jobWorkflow(entry) {
  const origin = queuedWorkspace(entry);
  const [task, icon] = queueWorkflows[origin?.task ?? entry?.panel] || queueWorkflows.generation;
  return { title: origin?.workflow ? `${task} · ${origin.name}` : task, icon, name: origin?.workflow ? origin.name : "" };
}

function savedImageUrl(image) {
  return "/api/image?" + new URLSearchParams({ filename: image.filename, subfolder: image.subfolder, type: "output" });
}

function syncSavedImageSelection() {
  for (const row of queueHistoryList.children) {
    row.querySelector(".queue-history-open").setAttribute("aria-pressed", row.dataset.id === job?.id);
  }
}

function renderSavedImages() {
  syncClearQueue();
  queueHistory.hidden = simplifyQueue || !savedImages.length;
  const images = queueHistory.hidden ? [] : savedImages;
  const ids = new Set(images.map(({ id }) => id));
  const existing = new Map([...queueHistoryList.children].map((row) => [row.dataset.id, row]));
  for (const [id, row] of existing) if (!ids.has(id)) row.remove();
  for (const [index, entry] of images.entries()) {
    const previous = existing.get(entry.id);
    const serialized = JSON.stringify(entry);
    if (previous && savedImageRows.get(previous) === serialized) {
      if (queueHistoryList.children[index] !== previous) queueHistoryList.insertBefore(previous, queueHistoryList.children[index] ?? null);
      continue;
    }
    previous?.remove();
    const row = $("#queue-history-template").content.firstElementChild.cloneNode(true);
    row.dataset.id = entry.id;
    savedImageRows.set(row, serialized);
    const origin = queuedWorkspace(entry);
    const { title: workflow } = jobWorkflow(entry);
    const video = entry.image.media_type === "video";
    const title = entry.settings.prompt?.trim().replace(/\s+/g, " ").slice(0, 100) || (video ? entry.image.filename : origin?.name || workflow);
    row.querySelector(".queue-title").textContent = title;
    const seed = row.querySelector(".queue-history-seed");
    const details = [Number.isSafeInteger(entry.seed) ? "Seed " + entry.seed : "", entry.imageCount > 1 ? entry.imageCount + " images" : ""].filter(Boolean);
    seed.textContent = seed.title = details.join(" · ");
    seed.hidden = !details.length;
    const open = row.querySelector(".queue-history-open");
    open.title = title + "\n" + workflow + " · " + entry.image.filename;
    open.setAttribute("aria-label", (video ? "View saved video · " : "View saved image · ") + title);
    const output = { ...entry.image, url: savedImageUrl(entry.image), media_type: video ? "video" : "image" };
    open.addEventListener("click", () => selectPreview({ ...entry, fromHistory: true, state: { status: "saved", images: [output], originalVideo: entry.originalVideo } }));
    const thumb = row.querySelector("img");
    if (video) {
      row.querySelector(".queue-history-thumb use").setAttribute("href", "#heading-video");
      const clip = document.createElement("video");
      clip.muted = clip.playsInline = true;
      clip.preload = "metadata";
      clip.src = output.url + "#t=0.1";
      clip.onerror = () => clip.remove();
      thumb.replaceWith(clip);
    } else {
      thumb.src = "/api/saved-image-thumbnail?" + new URLSearchParams({ id: entry.id });
      thumb.addEventListener("error", () => {
      if (thumb.dataset.fallback) thumb.hidden = true;
      else { thumb.dataset.fallback = "true"; thumb.src = output.url; }
      });
    }
    setupReuse(row.querySelector(".queue-history-reuse"), entry, title);
    queueHistoryList.insertBefore(row, queueHistoryList.children[index] ?? null);
  }
  syncSavedImageSelection();
}

async function refreshSavedImages() {
  if (shuttingDown || stopped) return;
  const version = ++savedImagesVersion;
  try {
    const entries = await api("/api/saved-images", undefined, 5000);
    if (version !== savedImagesVersion || JSON.stringify(entries) === JSON.stringify(savedImages)) return;
    savedImages = entries;
    renderSavedImages();
  } catch { /* Keep the most recent local list until Arcshift reconnects. */ }
}

function setupReuse(reuse, entry, title) {
  const origin = queuedWorkspace(entry);
  reuse.setAttribute("aria-label", "Reuse settings · " + title);
  reuse.disabled = !origin || !Object.keys(entry.settings).length;
  let feedbackTimer;
  reuse.addEventListener("click", async () => {
    if (shuttingDown || stopped || reuse.getAttribute("aria-busy") === "true") return;
    clearTimeout(feedbackTimer);
    delete reuse.dataset.state;
    reuse.setAttribute("aria-busy", "true");
    queueHistoryMessage.textContent = "";
    try {
      await reuseSavedSettings(entry, origin);
      if (workspace !== origin) return;
      reuse.dataset.state = "applied";
      queueHistoryMessage.textContent = "Settings loaded · " + jobWorkflow(entry).title;
      feedbackTimer = setTimeout(() => { delete reuse.dataset.state; }, 2400);
    } catch (failure) { error("Could not load saved settings. " + failure.message); }
    finally { reuse.removeAttribute("aria-busy"); }
  });
}

async function reuseSavedSettings(entry, origin) {
  if (shuttingDown || stopped || !origin) return;
  pinnedPrompts.delete(origin.id);
  const previous = profileSettings.get(origin.id) || restoreWorkspace(origin, (await api("/api/bootstrap?panel=" + origin.panel)).defaults);
  const captured = entry.settings;
  const restored = { ...previous, ...captured };
  for (const field of ["character", "lm"]) {
    if (captured[field]) restored[field] = { ...previous[field], ...captured[field] };
  }
  const profile = restoreProfile(previous, restored);
  profileSettings.set(origin.id, profile);
  store("settings", profile, origin.id);
  if (workspace === origin) {
    clearContinuation();
    settings = profile;
    await refresh();
  } else {
    history.pushState(history.state, "", origin.hash);
    await switchPanel();
  }
}

function syncClearQueue() {
  $("#clear-queue").hidden = !savedImages.length && !jobs.some((item) => queueFailures.has(item.state.status));
}

$("#clear-queue").addEventListener("click", async ({ currentTarget: button }) => {
  const ids = savedImages.map(({ id }) => id);
  const failures = jobs.filter((item) => queueFailures.has(item.state.status));
  button.disabled = true;
  try {
    if (ids.length) {
      await api("/api/saved-images/clear", { ids });
      await refreshSavedImages();
      workspaceEvents.postMessage({ savedImagesChanged: true });
    }
    for (const entry of failures) {
      if (jobs.includes(entry)) dismissQueueJob(entry);
    }
  } catch (failure) { error(failure.message, "#result-error"); }
  finally { button.disabled = false; }
});

function renderQueue() {
  syncClearQueue();
  for (const entry of jobs.filter((item) => !visibleQueueJob(item))) {
    jobs.splice(jobs.indexOf(entry), 1);
    document.getElementById(`queue-${entry.id}`)?.remove();
  }
  $("#queue-empty").hidden = jobs.length > 0;
  const failures = jobs.filter((entry) => queueFailures.has(entry.state.status)).length;
  $("#queue-count").textContent = jobs.length - failures;
  const pendingReview = jobs.filter((entry) => entry.state.status === "approval" && !entry.cancelRequested && !reviewPhase(entry)).length;
  const running = jobs.filter((entry) => entry.state.status === "running" && !entry.cancelRequested && !reviewPhase(entry)).length;
  const queued = jobs.filter((entry) => entry.state.status === "queued" && !entry.cancelRequested).length;
  const saving = jobs.filter((entry) => reviewPhase(entry) === "saving").length;
  const workSummary = pendingReview ? `${pendingReview} awaiting approval` : running ? `${running} running` : saving ? `${saving} saving` : queued ? `${queued} queued` : "";
  const attention = failures ? `${failures} ${failures === 1 ? "needs" : "need"} attention` : "";
  const summary = [queueSaveTimer && "Saved", workSummary, attention].filter(Boolean).join(" · ");
  const queueStatus = $("#queue-summary-state");
  if (queueStatus.textContent !== summary) queueStatus.textContent = summary;
  queueStatus.toggleAttribute("data-saved", !!queueSaveTimer);
  queueStatus.hidden = !summary;
  for (const [index, entry] of jobs.entries()) {
    const title = entry.label || "Generation";
    let row = document.getElementById(`queue-${entry.id}`);
    if (!row) {
      row = $("#queue-row-template").content.firstElementChild.cloneNode(true);
      row.id = `queue-${entry.id}`;
      const { title: workflow, icon, name } = jobWorkflow(entry);
      const select = row.querySelector(".queue-select");
      const state = row.querySelector(".queue-status");
      row.querySelector(".queue-kind use").setAttribute("href", `#heading-${entry.refmodCreation ? "person" : icon}`);
      row.querySelector(".queue-title").textContent = name ? `${name} · ${title}` : title;
      state.id = `${row.id}-status`;
      select.title = `${workflow} · ${title}`;
      select.setAttribute("aria-label", select.title);
      select.setAttribute("aria-describedby", state.id);
      select.addEventListener("click", () => selectJob(entry.id));
      if (entry.settings) {
        const reuse = $("#queue-history-template").content.querySelector(".queue-history-reuse").cloneNode(true);
        reuse.title = "Reuse settings with current inputs";
        setupReuse(reuse, entry, title);
        select.after(reuse);
      }
      row.querySelector(".queue-cancel").addEventListener("click", () => {
        if (queueFailures.has(entry.state.status)) dismissQueueJob(entry);
        else void cancelJob(entry);
      });
      $("#queue-list").append(row);
    }
    const status = entry.state.status;
    const canceling = entry.canceling || (entry.cancelRequested && !terminal.has(status));
    row.classList.toggle("selected", entry.id === job?.id);
    row.querySelector(".queue-select").setAttribute("aria-pressed", entry.id === job?.id);
    const badge = row.querySelector(".queue-status");
    const display = canceling ? "canceling" : reviewPhase(entry) || status;
    const { step, steps, position } = entry.state;
    const label = {
      queued: position > 0 ? `Queued · ${position}` : "Queued",
      running: progressPercent(entry.state) === null ? "Running" : `Step ${step}/${steps}`,
      approval: "Needs review", saving: "Saving…", discarding: "Discarding…", canceling: "Canceling…",
      failed: "Failed", missing: "Unavailable",
    }[display] || "Queued";
    if (badge.textContent !== label) badge.title = badge.textContent = label;
    if (badge.dataset.state !== display) badge.dataset.state = display;
    const cancel = row.querySelector(".queue-cancel");
    const action = queueFailures.has(status) ? "Dismiss job" : "Cancel job";
    if (cancel.title !== action) cancel.title = action;
    cancel.setAttribute("aria-label", `${action} ${index + 1} · ${title}`);
    cancel.disabled = canceling || entry === animatingJob;
  }
  syncSavedImageSelection();
  renderTabTitle();
}

function renderWorkingField(id) {
  const field = $(".working-field");
  if (field.dataset.job === id) return;
  field.dataset.job = id;

  // Use the job ID as a seed so reopening the preview restores the same composition.
  let seed = 0;
  for (const character of id) seed = (Math.imul(seed, 31) + character.charCodeAt(0)) >>> 0;
  function between(min, max) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return min + (max - min) * seed / 0x100000000;
  }
  const width = Math.round(between(4, 10)), height = Math.round(between(3, 7));
  const tile = between(0, 1) < .5
    ? `conic-gradient(at ${width}px ${height}px, transparent 0deg 270deg, #000 270deg)`
    : `radial-gradient(ellipse ${width / 2}px ${height / 2}px at ${width / 2}px ${height / 2}px, #000 80%, transparent)`;
  field.style.setProperty("--preview-pattern", `${tile} center / ${Math.round(between(19, 30))}px ${Math.round(between(18, 27))}px`);

  const waves = Array.from({ length: 3 }, (_, index) => {
    const wave = document.createElement("span");
    wave.className = "working-wave";
    const bearing = between(0, Math.PI * 2), distance = between(24, 76), curve = between(-27, 27);
    const originX = between(-17, 17), originY = between(-12, 12);
    const tilt = between(-90, 90), turn = between(-58, 58), stretch = between(.5, 1.4);
    const startScale = between(.18, 1.1), endScale = between(.55, 2.2), swell = between(.04, .35);
    const crest = Math.round(between(42, 80)), edge = Math.round(between(8, 18));
    const color = `var(--preview-wave-rgb, ${Math.round(between(170, 224))} ${Math.round(between(202, 242))} 255)`;
    wave.style.background = `radial-gradient(ellipse closest-side, rgb(${color} / ${between(.10, .45).toFixed(2)}),
      rgb(${color} / .06) ${crest - edge - 8}%, rgb(${color} / .18) ${crest - edge}%,
      rgb(${color} / .84) ${crest}%, transparent ${crest + edge}%)`;
    wave.style.setProperty("--wave-duration", `${between(3.1, 5.8).toFixed(2)}s`);
    wave.style.setProperty("--wave-phase", `-${between(.2, 2.4).toFixed(2)}s`);
    wave.style.setProperty("--wave-brightness", index === 0 ? "1" : between(.44, .78).toFixed(2));
    for (const [stop, progress] of [["start", 0], ["rise", .28], ["fall", .68], ["end", 1]]) {
      const arc = Math.sin(progress * Math.PI);
      const travel = (progress - .5) * distance;
      const x = originX + Math.cos(bearing) * travel - Math.sin(bearing) * arc * curve;
      const y = originY + Math.sin(bearing) * travel + Math.cos(bearing) * arc * curve;
      const scale = startScale + (endScale - startScale) * progress + arc * swell;
      wave.style.setProperty(`--wave-${stop}`, `translate(${x.toFixed(2)}%, ${y.toFixed(2)}%) rotate(${(tilt + turn * progress).toFixed(2)}deg) scale(${scale.toFixed(3)}, ${(scale * stretch).toFixed(3)})`);
    }
    return wave;
  });
  field.replaceChildren(...waves);
}

function selectJob(id) {
  const selected = jobs.find((entry) => entry.id === id);
  if (selected) selectPreview(selected);
}

function dismissQueueJob(entry) {
  const index = jobs.indexOf(entry);
  jobs.splice(index, 1);
  document.getElementById(`queue-${entry.id}`).remove();
  const next = jobs[index] || jobs.at(-1);
  if (job === entry) selectPreview(next ?? null);
  else { renderQueue(); saveJobs(); }
  const target = next ? document.querySelector(`#queue-${next.id} .queue-select`) : generateButton;
  target?.focus();
}

function selectPreview(selected) {
  if (selected !== job) {
    const sendMenu = $("#send-preview-options");
    if (sendMenu.matches(":popover-open")) sendMenu.hidePopover();
    error("", "#result-error");
    previewUrl = "";
    $("#compare-audio [value=enhanced]").checked = true;
    $("#preview-image").removeAttribute("src");
    $("#preview-image").hidden = true;
    clearPreviewVideo();
    $("#empty-preview").hidden = false;
    showPreviewMediaInfo();
  }
  job = selected;
  if (selected && !selected.fromHistory) renderWorkingField(selected.id);
  updateStatus(job?.state ?? { status: "idle" });
  renderQueue(); saveJobs();
}
const normalized = (value) => value.replaceAll("\\", "/").toLowerCase();
const basename = (value) => value.split(/[\\/]/).pop().replace(/\.(safetensors|ckpt|pt)$/i, "");

function syncSelectionIndicator(group) {
  const active = group?.querySelector(':scope > :is([aria-current="page"], [aria-selected="true"], [aria-pressed="true"], label:has(> input:checked))');
  if (!active?.offsetWidth) return;
  const position = {
    x: active.offsetLeft,
    y: active.offsetTop,
    w: active.offsetWidth,
    h: active.offsetHeight,
  };
  for (const [key, value] of Object.entries(position)) group.style.setProperty(`--selection-${key}`, `${value}px`);
  group.setAttribute("data-tab-indicator", "");
}

function selectWorkflowTab() {
  const selected = workflowLinks.find((link) => workspaceForRoute(link.hash).task === workspace.task);
  for (const link of workflowLinks) {
    link.hidden = link !== selected && !visibleWorkspaces.includes(workspaceForRoute(link.hash).task);
    link.classList.toggle("active", link === selected);
    if (link === selected) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (selected && workflowNav.scrollWidth > workflowNav.clientWidth) {
    const nav = workflowNav.getBoundingClientRect(), tab = selected.getBoundingClientRect();
    if (tab.left < nav.left) workflowNav.scrollLeft += tab.left - nav.left;
    else if (tab.right > nav.right) workflowNav.scrollLeft += tab.right - nav.right;
  }
  syncSelectionIndicator(workflowNav);
}

function finishTitleMotion() {
  if (!titleMotion) return;
  const { title, animations } = titleMotion;
  titleMotion = null;
  for (const animation of animations) animation.cancel();
  workspaceTitle.textContent = title;
  workspaceTitle.classList.remove("is-changing");
}

function setWorkspaceTitle(title, animate) {
  const previous = workspaceTitle.textContent;
  if (previous === title) return;
  const startWidth = animate && !skipMotion() ? workspaceTitle.getBoundingClientRect().width : 0;
  finishTitleMotion();
  workspaceTitle.parentElement.setAttribute("aria-label", title);
  workspaceTitle.textContent = title;
  if (!startWidth) return;
  const endWidth = workspaceTitle.getBoundingClientRect().width;

  let firstChanged = 0;
  while (previous[firstChanged] === title[firstChanged]) firstChanged++;
  const glyphs = (text, outgoing) => Array.from(text.slice(firstChanged), (letter) => {
    const glyph = document.createElement("span");
    glyph.className = "workspace-title-letter";
    if (outgoing) glyph.dataset.glyph = letter;
    else glyph.textContent = letter;
    return glyph;
  });
  const incomingLetters = glyphs(title, false), outgoingLetters = glyphs(previous, true);
  const tail = document.createElement("span"), outgoing = document.createElement("span");
  tail.className = "workspace-title-tail";
  outgoing.className = "workspace-title-outgoing";
  outgoing.setAttribute("aria-hidden", "true");
  outgoing.append(...outgoingLetters);
  tail.append(...incomingLetters, outgoing);
  workspaceTitle.replaceChildren(title.slice(0, firstChanged), tail);
  workspaceTitle.classList.add("is-changing");

  const duration = 360, easing = "cubic-bezier(.22, 1, .36, 1)";
  const width = workspaceTitle.animate([{ width: `${startWidth}px` }, { width: `${endWidth}px` }], { duration, easing });
  const animations = [width];
  for (const [index, letter] of outgoingLetters.entries()) {
    animations.push(letter.animate([
      { opacity: 1, translate: "0 0", filter: "blur(0)" },
      { opacity: 0, translate: "0 -.32em", filter: "blur(3px)" },
    ], { duration: 155, delay: Math.min(index, 10) * 5, easing: "ease-in", fill: "both" }));
  }
  for (const [index, letter] of incomingLetters.entries()) {
    animations.push(letter.animate([
      { opacity: 0, translate: "0 .38em", filter: "blur(3px)" },
      { opacity: 1, translate: "0 0", filter: "blur(0)" },
    ], { duration: 230, delay: 40 + Math.min(index, 10) * 9, easing, fill: "both" }));
  }
  const motion = titleMotion = { title, animations };
  width.onfinish = () => { if (titleMotion === motion) finishTitleMotion(); };
}

function renderWorkspaceHeader(animateTitle = false) {
  const [title, icon] = queueWorkflows[workspace.task];
  setWorkspaceTitle(title, animateTitle);
  $("#workflow-heading-icon").setAttribute("href", `#heading-${icon}`);
  const character = workspace.task === "character";
  $("#workflow-picker").hidden = character;
  $("#character-services").hidden = !character;
  for (const link of $$("#character-services a")) {
    if (link.hash === workspace.hash) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
  workflowSelect.hidden = !workspace.workflow;
  const fixed = $("#workflow-fixed");
  fixed.hidden = !!workspace.workflow;
  if (workspace.workflow) {
    const options = WORKSPACES.filter((item) => item.task === workspace.task);
    if (workflowSelect.dataset.task !== workspace.task) {
      workflowSelect.replaceChildren(...options.map((item) => new Option(item.name, item.workflow)));
      workflowSelect.dataset.task = workspace.task;
    }
    workflowSelect.value = workspace.workflow;
  } else fixed.textContent = workspace.name;
  $("#generation-form").setAttribute("aria-label", `${panel === "post" ? title : workspace.name} settings`);
  renderTabTitle();
}

function setupGlassPointer() {
  const workspace = $(".workspace");
  const surfaces = ".topbar, .compose-panel, .workflow-inspector, .preview-panel, .queue-panel";
  const enabled = matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) and (forced-colors: none) and (not (prefers-reduced-transparency: reduce))");
  let active, target, x, y, frame = 0;

  function clear() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    active?.removeAttribute("data-glass-pointer");
    active = target = null;
  }

  workspace.addEventListener("pointermove", (event) => {
    if (skipMotion() || !enabled.matches || event.pointerType !== "mouse") return;
    target = event.target.closest(surfaces);
    if (!target) { clear(); return; }
    x = event.clientX;
    y = event.clientY;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const bounds = target.getBoundingClientRect();
      target.style.setProperty("--glass-pointer-x", `${x - bounds.left - target.clientLeft}px`);
      target.style.setProperty("--glass-pointer-y", `${y - bounds.top - target.clientTop}px`);
      if (target === active) return;
      active?.removeAttribute("data-glass-pointer");
      target.setAttribute("data-glass-pointer", "");
      active = target;
    });
  }, { passive: true });
  workspace.addEventListener("pointerleave", clear);
  window.addEventListener("blur", clear);
  enabled.addEventListener("change", clear);
  return clear;
}

function playGlassCue(element, keyframes, duration) {
  element.getAnimations().find((animation) => animation.id === "glass-cue")?.cancel();
  if (!skipMotion() && glassCueMotion.matches && keyframes) {
    element.animate(keyframes, { id: "glass-cue", duration, easing: "cubic-bezier(.22, 1, .36, 1)" });
  }
}

function acknowledgeChoice(element) {
  playGlassCue(element, [
    { borderColor: "var(--selection-glow-edge, #89909d)", boxShadow: "inset 0 0 12px rgb(var(--selection-glow-rgb, 185 196 219) / .12), 0 0 8px rgb(var(--selection-glow-rgb, 185 196 219) / .12)" },
    {},
  ], 390);
}

function cancelTabAnimation(element) {
  element.getAnimations().find((animation) => animation.id === "tab-content")?.cancel();
}

function animateTabContent(element, from, duration) {
  cancelTabAnimation(element);
  if (!skipMotion()) {
    const to = from.translate ? { opacity: 1, translate: "0 0" } : { opacity: 1 };
    element.animate([from, to], {
      id: "tab-content", duration, easing: "cubic-bezier(.22, 1, .36, 1)",
    });
  }
}

function beginWorkspaceTransition() {
  const phase = workflowGrid.dataset.workspaceTransition;
  const alreadyWaiting = phase === "leaving" || phase === "loading";
  if (!alreadyWaiting) {
    workflowGrid.dataset.workspaceTransition = "leaving";
    workflowGrid.removeAttribute("data-workspace-skeleton");
  }
  const started = alreadyWaiting ? workspaceTransition.started : performance.now();
  const elapsed = performance.now() - started;
  const leaveTime = skipMotion() ? 0 : 120;
  const transition = { started, ready: elapsed >= leaveTime ? Promise.resolve()
    : new Promise((resolve) => setTimeout(resolve, leaveTime - elapsed)) };
  workspaceTransition = transition;
  for (const column of workflowContent) {
    column.inert = true;
    column.setAttribute("aria-busy", "true");
  }
  if (phase !== "loading") setTimeout(() => {
    if (workspaceTransition !== transition || workflowGrid.dataset.workspaceTransition !== "leaving") return;
    workflowGrid.dataset.workspaceTransition = "loading";
    workflowGrid.setAttribute("data-workspace-skeleton", "");
  }, Math.max(0, leaveTime + 40 - elapsed));
  return transition;
}

function finishWorkspaceTransition(transition) {
  if (!transition || workspaceTransition !== transition) return;
  for (const column of workflowContent) {
    column.inert = isModelBlocked();
    column.removeAttribute("aria-busy");
  }
  const clear = () => {
    if (workspaceTransition !== transition) return;
    workspaceTransition = null;
    workflowGrid.removeAttribute("data-workspace-transition");
    workflowGrid.removeAttribute("data-workspace-skeleton");
  };
  if (skipMotion()) clear();
  else {
    workflowGrid.dataset.workspaceTransition = "entering";
    setTimeout(clear, 220);
  }
}

function currentModelSetup() {
  return bootstrap?.catalog && !$("#connection").classList.contains("offline")
    ? bootstrap.modelSetup ?? null : undefined;
}

function isModelBlocked() { return Boolean(currentModelSetup()); }

function optionalNodeSetup(packageId) {
  if (currentModelSetup() === undefined) return undefined;
  const nodePacks = (bootstrap.nodeDependencies || []).filter(({ id, required, installed }) => {
    if (required || installed || (packageId && id !== packageId)) return false;
    const post = settings?.post;
    if (panel !== "post" || !post) return true;
    const { effects } = post;
    switch (id) {
      case "seedvr2_videoupscaler": return postUpscaler(post) === "seedvr2";
      case "rtx": return effects.upscale && postUpscaler(post) === "rtx";
      case "comfyui:Model Upscaler": return effects.upscale && postUpscaler(post) === "model";
      case "rife": return post.mediaType === "video" && effects.interpolation;
      case "mmaudio": return post.mediaType === "video" && effects.enhanceAudio && post.audioLevel > 0;
      case "arcshift:Voice enhancement": return post.mediaType === "video" && effects.enhanceAudio;
      case "arcshift:Watermark": return effects.watermark;
      case "arcshift:Video effects": return post.mediaType === "video" && ["transitions", "colorSuite", "deflicker", "motionBlur", "filmGrain"].some((key) => effects[key]);
      default: return true;
    }
  });
  return nodePacks.length ? { name: workspace.name, nodePacks } : null;
}

function renderOptionalNodeNotice() {
  const optional = optionalNodeSetup(), notice = $("#workspace-node-notice");
  notice.hidden = isModelBlocked() || !optional;
  if (notice.hidden) return false;
  const missing = (packId) => optional.nodePacks.some(({ id }) => id === packId);
  const needsKJNodes = panel === "video" && !continuationSource && settings?.lowVram && missing("comfyui-kjnodes");
  const setupButton = $("#workspace-node-setup");
  setupButton.value = needsKJNodes ? "comfyui-kjnodes" : "";
  setupButton.textContent = needsKJNodes ? "Set up KJNodes" : "Set up nodes";
  let warning = "";
  if (panel === "post" && settings?.post?.effects?.upscale && missing("seedvr2_videoupscaler")) {
    warning = settings.post.mediaType === "video" ? "Install SeedVR2 or choose NVIDIA RTX VSR in Upscale." : "Install SeedVR2 or choose Model Upscaler in Upscale.";
  } else if (needsKJNodes) {
    warning = "Low VRAM needs KJNodes. Install its nodes or turn off Low VRAM.";
  }
  const features = [...new Set(optional.nodePacks.map(({ feature, name }) => feature || name))];
  $("#workspace-node-notice-label").textContent = warning || "Optional nodes for " + features.join(", ");
  return Boolean(warning);
}

function renderModelCover() {
  const setup = currentModelSetup();
  const locked = Boolean(setup);
  workspaceModelCover.hidden = !locked;
  workflowGrid.toggleAttribute("data-model-blocked", locked);
  for (const column of workflowContent) column.inert = locked || column.hasAttribute("aria-busy");
  $("#preview-workspace").inert = locked;
  renderOptionalNodeNotice();
  if (locked) {
    const nodes = setup.nodePacks?.some(({ installed }) => !installed);
    const files = setup.fileIds?.length;
    const missingSwapLora = setup.stage === "character-swap" && setup.fileIds?.includes("h3-image-character-swap-lora");
    const loraOnly = missingSwapLora && files === 1 && !nodes;
    $("#workspace-model-cover-title").textContent = missingSwapLora ? "Character Swap LoRA missing" : nodes ? "Finish workflow setup" : "Finish model setup";
    $("#workspace-model-requirement").textContent = loraOnly ? "Install the required LoRA to use" : nodes
      ? (files ? "Set up the missing models and nodes to use" : "Set up the missing ComfyUI nodes to use")
      : "Install the missing models to use";
    $("#workspace-model-setup-label").textContent = loraOnly ? "Set up LoRA" : nodes ? "Set up workflow" : "Set up models";
    $("#workspace-model-required").textContent = setup.name;
    if ($("#send-preview-options").matches(":popover-open")) $("#send-preview-options").hidePopover();
  } else $("#workspace-model-status").hidden = true;
}

async function openModelSetup(optional = false) {
  const workspaceId = workspace.id;
  const status = $("#workspace-model-status");
  const trigger = optional ? $("#workspace-node-setup") : workspaceModelButton;
  const packageId = optional ? trigger.value : "";
  status.hidden = true;
  trigger.disabled = true;
  try {
    const { openWorkspaceModelSetup } = await import("./workspace-model-setup.js");
    const getSetup = () => workspace.id === workspaceId ? (optional ? optionalNodeSetup(packageId) : currentModelSetup()) : undefined;
    const installAvailable = () => bootstrap?.nodeInstallAvailable === true;
    const restartAvailable = () => bootstrap?.nodeRestartAvailable === true;
    if (getSetup()) await openWorkspaceModelSetup({ api, getSetup, refresh, installAvailable, restartAvailable, restart: restartWhenIdle });
  } catch (failure) {
    if (workspace.id !== workspaceId) return;
    if (optional) error(failure.message || "Could not open node setup.");
    else if (isModelBlocked()) {
      status.textContent = failure.message || "Could not open model setup.";
      status.hidden = false;
    }
  } finally { trigger.disabled = false; }
}

function selectInspectorTab(name, animate = true) {
  const available = inspectorButtons.filter((button) => !button.hidden);
  const selected = available.find((button) => button.dataset.inspectorTarget === name) || available[0];
  if (!selected) return;
  const previous = available.find((button) => button.getAttribute("aria-selected") === "true");
  const key = selected.dataset.inspectorTarget;
  const selectedPanel = inspectorPanels.find((section) => section.dataset.inspectorPanel === key);
  for (const button of inspectorButtons) {
    button.setAttribute("aria-selected", String(button === selected));
    button.tabIndex = button === selected ? 0 : -1;
  }
  syncSelectionIndicator(inspectorNav);
  for (const section of inspectorPanels) {
    if (section !== selectedPanel && !section.hidden) cancelTabAnimation(section);
    section.hidden = section !== selectedPanel;
  }
  inspectorSelection.set(workspace.id, key);
  if (previous === selected) return;
  inspectorContent.scrollTop = 0;
  if (animate && previous) {
    const direction = available.indexOf(selected) > available.indexOf(previous) ? 1 : -1;
    animateTabContent(selectedPanel, { opacity: .52, translate: `${6 * direction}px 0` }, 190);
  }
}

const promptMode = $("#prompt-mode"), promptFields = $("#prompt-fields");
const promptParts = ["Subject", "Outfit", "Pose", "Setting", "Camera", "Style"].map((name) => {
  const label = document.createElement("label");
  const field = document.createElement("textarea");
  field.rows = 2;
  field.spellcheck = false;
  field.setAttribute("form", "generation-form");
  label.append(name, field);
  promptFields.append(label);
  return { name, field };
});

function renderPromptMode() {
  promptMode.hidden = workspace.task !== "generation";
  const fields = !promptMode.hidden && read("promptMode") === "fields";
  promptMode.querySelector(`input[value="${fields ? "fields" : "text"}"]`).checked = true;
  syncSelectionIndicator(promptMode);
  $("#prompt").hidden = fields;
  promptFields.hidden = !fields;
  promptToggle.setAttribute("aria-controls", fields ? "prompt-fields" : "prompt");
  promptParts[0].field.setCustomValidity("");
  if (!fields) return;

  const values = promptParts.map(() => []);
  let index = 0;
  for (const line of settings.prompt.split(/\r?\n/)) {
    const heading = line.match(/^\s*[-*•]?\s*([a-z]+)\s*:\s*/i);
    const next = heading ? promptParts.findIndex(({ name }) => name.toLowerCase() === heading[1].toLowerCase()) : -1;
    if (next >= 0) index = next;
    values[index].push(next >= 0 ? line.slice(heading[0].length) : line);
  }
  promptParts.forEach(({ field }, i) => { field.value = values[i].join("\n").trim(); });
  promptFields.scrollTop = 0;
}

promptMode.addEventListener("change", (event) => {
  store("promptMode", event.target.value);
  renderPromptMode();
  syncControls();
});
promptFields.addEventListener("input", () => {
  const prompt = $("#prompt");
  prompt.value = promptParts.filter(({ field }) => field.value.trim())
    .map(({ name, field }) => `- ${name}: ${field.value.trim()}`).join("\n");
  prompt.dispatchEvent(new Event("input", { bubbles: true }));
});

function setPromptExpanded(expanded) {
  $(".studio-grid").classList.toggle("prompt-expanded", expanded);
  promptToggle.setAttribute("aria-expanded", String(expanded));
  const label = expanded ? "Narrow prompt" : "Widen prompt";
  promptToggle.setAttribute("aria-label", label);
  promptToggle.title = label;
  promptToggle.querySelector("use").setAttribute("href", expanded ? "#prompt-narrow-icon" : "#prompt-widen-icon");
}

function setSettingsExpanded(section, expanded) {
  const disclosure = section.firstElementChild.querySelector(".settings-disclosure");
  section.toggleAttribute("data-settings-collapsed", !expanded);
  disclosure.setAttribute("aria-expanded", String(expanded));
  disclosure.title = expanded ? "Collapse settings" : "Expand settings";
}

function setupSettingsDisclosures() {
  const sections = $$("#generation-form :is(.settings-section, .video-size-section, .advanced, [data-settings-disclosure])");
  for (const [index, section] of sections.entries()) {
    const [header, ...content] = section.children;
    const title = header.querySelector("h2");
    const enable = header.querySelector(".switch");
    title.id ||= `settings-section-${index}-title`;
    const disclosure = document.createElement("button");
    disclosure.type = "button";
    disclosure.className = "settings-disclosure";
    disclosure.setAttribute("aria-labelledby", title.id);
    disclosure.setAttribute("aria-controls", content.map((element, itemIndex) => {
      element.id ||= `settings-section-${index}-content-${itemIndex}`;
      return element.id;
    }).join(" "));
    header.insertBefore(disclosure, enable);
    setSettingsExpanded(section, true);
    disclosure.addEventListener("click", () => setSettingsExpanded(section, section.hasAttribute("data-settings-collapsed")));
    enable?.addEventListener("input", (event) => {
      if (event.target.checked) setSettingsExpanded(section, true);
    });
  }
}

function markChanged(element) {
  const path = element.dataset.setting;
  if (!path || !bootstrap || !["number", "select-one"].includes(element.type)) return;
  if (element.title && !element.hasAttribute("data-default")) return;
  const initial = get(path, bootstrap.defaults);
  const changed = initial != null && initial !== "" && element.value !== String(initial);
  if (changed) {
    const description = "Default: " + initial;
    element.title = description;
    element.dataset.default = initial;
    element.setAttribute("aria-description", description);
  } else if (element.hasAttribute("data-default")) {
    if (element.title === "Default: " + element.dataset.default) element.removeAttribute("title");
    element.removeAttribute("data-default");
    element.removeAttribute("aria-description");
  }
}

function setControl(element, value) {
  if (element.id === "steps-slider") element.max = Math.max(64, Math.min(Number(value) || 0, Number($("#steps").max)));
  if (element.type === "checkbox") element.checked = value;
  else if (element.type === "radio") {
    element.checked = element.value === String(value);
    if (element.checked) syncSelectionIndicator(element.closest(".segment-options"));
  }
  else element.value = value ?? "";
  markChanged(element);
}

function fillSelect(id, options, value) {
  const select = $(id);
  select.replaceChildren();
  const present = options.some((option) => normalized(option) === normalized(value));
  const names = present ? options : [value, ...options];
  for (const name of names) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = !name ? "Choose a model" : name + (!present && name === value && options.length ? " · not found" : "");
    option.selected = normalized(name) === normalized(value);
    select.append(option);
  }
}

const refmodLabel = (name) => name.replace(/^studio\/[a-f0-9-]{36}\//, "");

function renderRefmods() {
  const library = bootstrap.catalog?.refmods || [];
  if (!settings.refmod && library.length) settings.refmod = library[0];
  const missing = settings.refmod && !library.includes(settings.refmod);
  const names = missing ? [settings.refmod, ...library] : library;
  $("#pruna-refmod").replaceChildren(...names.map((name) => {
    const label = refmodLabel(name);
    const duplicate = label !== name && names.some((other) => other !== name && refmodLabel(other) === label);
    const unavailable = missing && name === settings.refmod;
    const option = new Option(unavailable ? `${label} · unavailable` : duplicate ? `${label} (${name.slice(7, 15)})` : label,
      name, false, name === settings.refmod);
    option.disabled = !!unavailable;
    return option;
  }));
}

function renderForm() {
  renderPromptMode();
  const editing = isMaskWorkspace();
  const i2i = panel === "i2i";
  const character = panel === "character";
  const post = panel === "post";
  const video = panel === "video";
  const pruna = panel === "pruna";
  videoDirector.activate(video);
  if (video || isImageEnhanceWorkspace()) {
    $(video ? "#video-enhance-body" : "#lm-body").append($("#enhance-connection"));
    const temperature = $(video ? "#video-enhance-temperature" : "#lm-temperature");
    const path = temperature.dataset.setting;
    setControl(temperature, get(path));
    set(path, temperature.valueAsNumber);
  }
  for (const element of $$("[data-panel-only]")) element.hidden = !element.dataset.panelOnly.split(" ").includes(panel);
  if (panel === "video-edit") $("#ve-character").append($("#swap-character"));
  else if ($("#ve-character").childElementCount) $(".prompt-section").before($("#swap-character"));
  $("#seed").max = panel === "video-edit" ? "4294967295" : "9007199254740991";
  $("#continuation-settings").hidden = !continuationSource;
  if (continuationSource) {
    for (const id of ["input", "advanced", "refmod"]) $("#inspector-tab-" + id).hidden = true;
    $(".video-size-section").hidden = true;
    $("#sampling-fields").closest("section").hidden = true;
  }
  const hasCharacter = !characterTab.hidden;
  if (post) {
    for (const section of inspectorPanels) section.hidden = true;
  } else selectInspectorTab(inspectorSelection.get(workspace.id), false);
  if (i2i) i2iMedia.refresh();
  if (workspace.task === "character") syncCharacterLibrary();
  renderWorkspaceHeader();
  $("#generation-form").noValidate = post;
  if (get(finishPath())) {
    buildFinishControls();
    renderFinishPresets();
  }
  if (post) { postMedia.render(bootstrap); syncControls(); return; }
  if (panel === "video-edit") {
    $("#seed").required = true;
    $("#seed-title .heading-label").textContent = "Seed";
    videoEdit.render(settings, bootstrap.catalog);
    renderLoras(); syncControls(); return;
  }
  if (panel === "character-swap") {
    $("#seed").required = true;
    $("#seed-title .heading-label").textContent = "Seed";
    for (const element of $$("[data-setting]")) setControl(element, get(element.dataset.setting));
    renderLoras(); syncControls(); return;
  }
  $("#sampling-fields").className = `fields ${panel === "edit" ? "two" : "three"}`;
  $("#prompt").placeholder = continuationSource ? "What happens next?" : video ? "Describe the scene, movement, dialogue and sound…" : editing ? "Describe what to change…" : hasCharacter ? "Describe the result, or add direction for Character Prompt…" : "Describe the image you want to create…";
  $("#seed-title .heading-label").textContent = video ? "Noise seed" : "Seed";
  $("#seed").required = pruna || panel === "qwen";
  if (video || pruna) renderRefmods();
  if (video) {
    renderVideoSettingsPresets();
    videoMedia.render(bootstrap);
    for (const element of $$("#enhance-connection [data-setting]")) setControl(element, get(element.dataset.setting));
    renderEnhancePresets(); renderVideoModels(); renderLoras(); syncControls();
    void loadVideoModels();
    return;
  }
  if (pruna) {
    if (!$$("[name=pruna-sampler]").some((option) => option.value === settings.sampler)) {
      settings.sampler = bootstrap.defaults.sampler;
      store("settings", settings);
    }
    if (bootstrap.catalog && !isModelBlocked() && !basename(settings.model).toLowerCase().startsWith("minimax_h3_image_")
      && !prunaFileMatch(bootstrap.catalog.models, settings.model)) {
      for (const key of ["model", "textEncoder", "vae"]) settings[key] = bootstrap.defaults[key];
      store("settings", settings);
    }
    for (const [key, id, names] of prunaFiles()) {
      if (!isModelBlocked()) settings[key] = prunaFileMatch(names, settings[key]) || settings[key];
      fillSelect(id, names, settings[key]);
    }
    for (const element of $$("[data-setting]")) setControl(element, get(element.dataset.setting));
    renderLoras(); syncControls(); return;
  }
  const catalog = bootstrap.catalog;
  if (catalog?.models.length && !isModelBlocked() && !catalog.models.some((name) => normalized(name) === normalized(settings.model))) {
    settings.model = catalog.models.find((name) => normalized(name) === normalized(bootstrap.defaults.model)) || catalog.models[0];
    saveSettings();
  }
  if (editing && catalog?.maskModels?.length && !catalog.maskModels.some((name) => normalized(name) === normalized(settings.maskModel))) {
    settings.maskModel = catalog.maskModels.find((name) => basename(name) === basename(bootstrap.defaults.maskModel)) || catalog.maskModels[0];
    saveSettings();
  }
  if (hasCharacter && settings.character.model && catalog?.visionModels.length && !catalog.visionModels.includes(settings.character.model)) {
    settings.character.model = "";
    saveSettings();
  }
  for (const [id, choices, value] of [
    ["#sampler", catalog?.samplers, settings.sampler], ["#scheduler", catalog?.schedulers, settings.scheduler],
    ["#model", catalog?.models, settings.model], ["#text-encoder", catalog?.textEncoders, settings.textEncoder],
    ["#vae", catalog?.vaes, settings.vae],
    ...(editing ? [["#mask-model", catalog?.maskModels, settings.maskModel]] : []),
    ...(hasCharacter ? [["#character-model", catalog?.visionModels, settings.character.model]] : []),
  ]) fillSelect(id, choices || [], value);
  if (hasCharacter && !$("#character-sections").children.length) {
    for (const { ignore, override, label } of bootstrap.characterSections) {
      const row = document.createElement("div"); row.className = "character-section";
      const toggle = document.createElement("label"); toggle.className = "check-label";
      const check = document.createElement("input"); check.type = "checkbox"; check.dataset.setting = `character.${ignore}`; check.setAttribute("form", "generation-form");
      toggle.append(check, ` Ignore ${label.toLowerCase()}`);
      const replacement = document.createElement("label"); replacement.dataset.characterOverride = ignore;
      replacement.append(`Replacement ${label.toLowerCase()}`);
      const input = document.createElement("input"); input.type = "text"; input.dataset.setting = `character.${override}`; input.placeholder = "Optional"; input.setAttribute("form", "generation-form");
      replacement.append(input); row.append(toggle, replacement); $("#character-sections").append(row);
    }
  }
  if (isImageEnhanceWorkspace()) {
    renderEnhancePresets();
    renderImageModels();
    void loadImageModels();
  }
  for (const element of $$("[data-setting]")) setControl(element, get(element.dataset.setting));
  renderLoras();
  if (hasCharacter) renderCharacterPresets();
  syncControls();
  if (character) void loadCharacterModels();
  if (editing) editMedia.refresh();
}

function prunaFileMatch(names, selected) {
  return names.find((name) => normalized(name) === normalized(selected))
    || names.find((name) => basename(name).toLowerCase() === basename(selected).toLowerCase());
}

function useAvailableModelChoices() {
  if (!bootstrap?.modelChoices || bootstrap.modelSetup || panel === "character-swap") return;
  const catalogueFields = { model: "models", textEncoder: "textEncoders", vae: "vaes", audioVae: "audioVaes" };
  let changed = false;
  for (const [key, choices] of Object.entries(bootstrap.modelChoices)) {
    if (!choices.length || typeof settings[key] !== "string") continue;
    const selected = prunaFileMatch(bootstrap.catalog[catalogueFields[key]] ?? choices, settings[key]) || choices[0];
    if (selected !== settings[key]) { settings[key] = selected; changed = true; }
  }
  if (changed) store("settings", settings);
}

function prunaFiles() {
  const catalog = bootstrap?.catalog;
  return [
    ["model", "#pruna-model", catalog?.models || [], "MiniMax H3 checkpoint"],
    ["textEncoder", "#pruna-encoder", catalog?.textEncoders || [], "MiniMax H3 text encoder"],
    ["vae", "#pruna-vae", catalog?.vaes || [], "MiniMax H3 Image VAE"],
    ["upsampler", "#pruna-upsampler", catalog?.upsamplers || [], "Pruna prompt upsampler"],
  ];
}

function prunaMissing() {
  if (!bootstrap?.catalog) return [];
  return prunaFiles().filter(([key, , names]) => (key !== "upsampler" || settings.upsamplePrompt)
    && !names.some((name) => normalized(name) === normalized(settings[key]))).map(([, , , label]) => label);
}

function syncRefmodControls() {
  const refmods = bootstrap?.catalog?.refmods || [];
  const canCreateRefmod = !!bootstrap?.catalog?.refmodVae;
  const available = refmods.includes(settings.refmod);
  const active = settings.refmodEnabled && available;
  setTabEnabled("refmod", active && settings.refmodStrength > 0, "RefMod");
  const refmodAsPicture = panel === "pruna" && settings.mode === "t2i" && active && settings.refmodStrength > 0;
  $("#pruna-refmod-enabled").checked = settings.refmodEnabled;
  $("#pruna-refmod-enabled").disabled = !settings.refmod && !refmods.length;
  $("#pruna-refmod").disabled = !settings.refmodEnabled || !refmods.length;
  $("#refmod-library-fields").hidden = !settings.refmodEnabled;
  $("#refmod-delete").hidden = !settings.refmodEnabled;
  $(".refmod-surface-body").hidden = !settings.refmodEnabled && !!refmods.length;
  $("#pruna-refmod-strength").hidden = !active;
  for (const control of $$("#pruna-refmod-strength input")) control.disabled = !active;
  if (panel === "pruna") {
    $("[data-setting=emptyImageReference]").disabled = settings.mode !== "t2i" || refmodAsPicture;
    $("#pruna-empty-reference-hint").textContent = refmodAsPicture
      ? "The active RefMod supplies <Picture 1>."
      : "Use a black frame as <Picture 1>.";
  }
  $("#refmod-create").disabled = !canCreateRefmod;
  $("#refmod-delete").disabled = !available;
  $("#pruna-refmod-hint").textContent = refmodAsPicture ? "The RefMod supplies Picture 1 as the visual reference for your subject."
    : settings.refmod && !available ? "This RefMod is unavailable. Choose another reference or turn RefMod off."
    : refmods.length ? "Describe the subject in the prompt. RefMods use visual content only."
    : canCreateRefmod ? "Create a reusable visual reference from your own photos."
    : "Creating RefMods requires ComfyUI-MiniMaxH3Mod and the MiniMax H3 video VAE.";
}

function setTabEnabled(id, enabled, label) {
  const tab = $(`#inspector-tab-${id}`);
  tab.toggleAttribute("data-enabled", enabled);
  tab.setAttribute("aria-description", `${label} ${enabled ? "on" : "off"}`);
}

function enhancementEnabled() {
  return panel === "video" ? settings[videoEnhanceSetting(settings)] === true
    : isImageEnhanceWorkspace() && settings.lmEnabled === true;
}

function setPromptReuse(enabled) {
  const prompt = read("lastEnhancedPrompt");
  if (enabled && prompt && enhancementEnabled()) pinnedPrompts.set(workspace.id, prompt);
  else pinnedPrompts.delete(workspace.id);
  syncControls();
  if (!enabled) void (panel === "video" ? loadVideoModels() : loadImageModels());
}

for (const toggle of $$("#image-reuse-prompt, #video-reuse-prompt")) toggle.onchange = event => setPromptReuse(event.target.checked);
$("#prompt-use-draft").onclick = () => setPromptReuse(false);

function syncPromptReuse() {
  const enabled = enhancementEnabled();
  const prefix = panel === "video" ? "#video" : "#image";
  const pinned = enabled && pinnedPrompts.get(workspace.id);
  const available = enabled && read("lastEnhancedPrompt");
  $("#prompt-reuse-notice").hidden = !pinned;
  $(prefix + "-reuse-group").hidden = !enabled;
  $(prefix + "-enhance-description").hidden = !!pinned;
  $(prefix + "-reuse-prompt").disabled = !available;
  $(prefix + "-reuse-prompt").checked = !!pinned;
  $(prefix + "-reuse-hint").textContent = pinned ? "LM Studio is skipped. Your draft stays unchanged."
    : available ? "Use the previous result without running LM Studio again." : "Generate with Enhance to unlock this option.";
  const preview = $(prefix + "-reuse-text");
  preview.hidden = !pinned;
  if (preview.value !== (pinned || "")) preview.value = pinned || "";
  $(panel === "video" ? "#video-enhance-body" : "#lm-body").hidden = !enabled || !!pinned;
  return !!pinned;
}

function syncControls() {
  const reusing = syncPromptReuse();
  videoTemplates?.sync();
  if (panel === "video" || panel === "generation" || panel === "i2i") {
    const preset = $(panel === "video" ? "#video-resolution-preset" : "#resolution-preset");
    preset.value = `${settings.width},${settings.height}`;
    if (preset.selectedIndex < 0) preset.value = "";
    updateSizePicker(preset);
    const orientation = settings.width === settings.height ? "Square" : settings.width > settings.height ? "Landscape" : "Portrait";
    const output = $("#dimension-orientation");
    output.value = orientation;
    output.parentElement.dataset.orientation = orientation.toLowerCase();
    const heading = preset.closest("section").querySelector(".section-heading h2");
    if (heading.nextElementSibling !== output.parentElement) heading.after(output.parentElement);
    output.parentElement.hidden = panel === "video" && settings.scaleMode !== "dimensions";
  }
  if (!promptFields.hidden) promptParts[0].field.setCustomValidity(reusing || settings.prompt.trim() ? "" : "Fill in at least one prompt field.");
  setTabEnabled("enhance", enhancementEnabled(), "Prompt enhancement");
  setTabEnabled("mask", isMaskWorkspace() && settings.maskEnabled === true, "Mask");

  if (panel === "video-edit") {
    for (const element of $$("[data-setting]")) {
      element.disabled = !element.closest('[data-panel-only~="video-edit"]') || (element.id === "seed" && settings.randomSeed);
    }
    $("#prompt").required = false;
    videoEdit.refresh(); syncButtons(); return;
  }

  if (panel === "character-swap") {
    for (const element of $$("[data-setting]")) {
      element.disabled = !!element.closest("[data-panel-only]")?.hidden || (element.dataset.setting === "seed" && settings.randomSeed);
    }
    $("#prompt").required = false;
    $("#prompt").placeholder = "Describe any other changes, like a different outfit or setting…";
    $("#prompt-count").textContent = `${settings.prompt.length} characters`;
    const notice = $("#swap-model-notice");
    const message = $("#swap-model-message");
    const modelError = bootstrap?.catalog?.characterSwapError
      || (settings.upsamplePrompt ? bootstrap?.catalog?.characterSwapUpsamplerError : "") || "";
    notice.hidden = !modelError;
    if (message.textContent !== modelError) message.textContent = modelError;
    syncButtons(); return;
  }
  if (panel === "pruna") {
    const editing = settings.mode === "edit";
    updateSizePicker($('[data-setting="ratio"]'));
    for (const element of $$("[data-pruna-mode]")) element.hidden = element.dataset.prunaMode !== settings.mode;
    for (const element of $$("[data-setting]")) element.disabled = !!element.closest("[data-panel-only]")?.hidden
      || !!element.closest("[data-pruna-mode]")?.hidden
      || (element.dataset.setting === "seed" && settings.randomSeed)
      || (element.dataset.setting === "upsampler" && !settings.upsamplePrompt);
    syncRefmodControls();
    $("#prompt").required = promptFields.hidden;
    $("#prompt").placeholder = editing ? "Describe what to change…" : "Describe the image…";
    $("#prompt-count").textContent = `${settings.prompt.length} characters`;
    const missing = prunaMissing(), notice = $("#pruna-model-notice");
    notice.hidden = !missing.length;
    notice.textContent = missing.length ? `Missing or unselected files: ${missing.join(", ")}. Install or select them, then reconnect.` : "";
    syncButtons(); return;
  }
  if (panel === "video") {
    const character = $("#swap-character");
    if (!continuationSource && settings.mode === "ref2va" && character.hidden) void swapProfiles.load(settings);
    character.hidden = !!continuationSource || settings.mode !== "ref2va";
    for (const element of $$("[data-setting]")) element.disabled = !!element.closest("[data-panel-only]")?.hidden
      || (continuationSource && !!element.closest("#inspector-panel-input, #sampling-fields, .video-size-section, [data-new-video]"))
      || videoMedia.disabled(element)
      || (element.dataset.setting === "lm.seed" && settings.lm?.randomSeed);
    syncRefmodControls();
    for (const element of $$("#lora-list input")) element.disabled = false;
    const i2va = settings.mode === "i2va", enhance = settings[videoEnhanceSetting(settings)];
    const toggle = $("#video-enhance-enabled");
    toggle.dataset.setting = videoEnhanceSetting(settings);
    toggle.checked = enhance;
    const vision = enhance && !reusing && videoModelHasVision(settings);
    const showFrame = vision && (!!continuationSource || i2va || settings.mode === "ref2va");
    $("#video-enhance-first-frame").hidden = !showFrame;
    $("#video-enhance-first-frame input").disabled = !showFrame;
    $("#video-enhance-frame-hint").textContent = !settings.enhanceUseFirstFrame ? "LM Studio receives only your prompt."
      : continuationSource ? "LM Studio sees the last frame of the selected clip and your prompt."
      : i2va ? "LM Studio sees the first frame and your prompt."
      : "LM Studio receives your prompt and the first frame if attached.";
    $("#video-enhance-reference").hidden = !!continuationSource || settings.mode !== "t2va" || !vision;
    $("#video-enhance-preset").disabled = $("#video-enhance-model").disabled = !enhance;
    const { loading, error: modelError, models = [], temperatureSupported } = currentVideoModelDiscovery() || {};
    const connectionSupported = videoModelDiscovery?.connectionOptionsSupported === true;
    $(".enhance-connection-fields").disabled = !enhance || reusing || !connectionSupported;
    $("#enhance-connection-note").hidden = videoModelDiscovery?.connectionOptionsSupported !== false;
    $("#video-enhance-temperature-field").hidden = !temperatureSupported;
    $("#video-enhance-temperature-note").hidden = temperatureSupported !== false;
    for (const control of $$('[data-setting="enhanceTemperature"]')) control.disabled = !enhance || !temperatureSupported;
    syncEnhancePresetActions();
    $("#prompt").required = !reusing && (!!continuationSource || !i2va || !showFrame || !settings.enhanceUseFirstFrame);
    const message = loading ? "Loading language models…" : modelError || (!models.length
      ? "Start the LM Studio Local Server and make a language model available."
      : !videoModelAvailable() ? "Select an available language model." : "");
    $("#video-vision-status").textContent = message;
    $("#video-vision-status").hidden = !message;
    $("#prompt-count").textContent = `${settings.prompt.length} characters`;
    videoMedia.refresh(); syncVideoSettingsPreset(); syncButtons(); return;
  }
  if (panel === "post") {
    for (const element of $$("[data-setting]")) element.disabled = !!element.closest("[data-panel-only]")?.hidden || postMedia.disabled(element);
    for (const element of $$("#lora-list input")) element.disabled = true;
    $("#prompt").required = false;
    postMedia.refresh(); syncButtons(); return;
  }
  if (isImageEnhanceWorkspace()) {
    $(".enhance-connection-fields").disabled = !settings.lmEnabled || reusing;
    $("#enhance-connection-note").hidden = true;
    syncEnhancePresetActions();
  }
  $("#finish-body").hidden = !settings.finishEnabled;
  const characterEnabled = !characterTab.hidden && settings.characterEnabled;
  const isCharacter = panel === "character";
  const describeImage = isCharacter && settings.describeImage;
  const characterTextOnly = isCharacter && !characterUsesImage(settings);
  $("#character-body").hidden = !characterEnabled;
  $("#prompt").required = promptFields.hidden && !characterEnabled && !isCharacter && !reusing;
  if (isCharacter) {
    $("#prompt").placeholder = "Describe what you’d like to change (optional)…";
    $("#character-use-image-options").hidden = !describeImage;
    $("#character-denoise-field").hidden = characterTextOnly;
    if (describeImage) syncCharacterVisionStatus();
  }
  for (const element of $$("[data-character-override]")) element.hidden = !settings.character?.[element.dataset.characterOverride];
  for (const element of $$("[data-setting]")) {
    const path = element.dataset.setting;
    element.disabled = !!element.closest("[data-panel-only]")?.hidden
      || (path.startsWith("mask") && !["maskEnabled", "maskModel"].includes(path) && !settings.maskEnabled)
      || (path === "maskTarget" && !settings.maskAuto)
      || (path.startsWith("lm.") && (!settings.lmEnabled || (reusing && path !== "lm.triggerWord")))
      || (path.startsWith("finish.") && !settings.finishEnabled)
      || (path.startsWith("character.") && !characterEnabled)
      || (element.closest("#character-use-image-options") && !describeImage)
      || (path === "visionModel" && !currentCharacterModels()?.models.length)
      || (path === "denoise" && characterTextOnly)
      || (path === "negative" && panel === "qwen" && settings.cfg === 1)
      || (path === "cacheDtype" && settings.cacheDevice === "off")
      || (path === "seed" && settings.randomSeed)
      || (path === "lm.seed" && settings.lm.randomSeed)
      || (path === "finish.seed" && settings.finish.randomSeed);
  }
  $("#prompt-count").textContent = `${settings.prompt.length} characters`;
  syncButtons();
  if (panel === "i2i") i2iMedia?.refresh();
}

function autoApproveEnabled() {
  return autoApprovalSupported && read(AUTO_APPROVE_KEY) === true;
}

function syncAutoApprove() {
  queueAutoApprove.disabled = !autoApprovalSupported || shuttingDown || stopped;
  queueAutoApprove.checked = autoApproveEnabled();
  queueAutoApproveControl.title = autoApprovalSupported ? "Automatically save new images and videos. Replacing an original always requires review."
    : "Restart Arcshift with Start Arcshift.bat to enable automatic approval.";
}

function generationRequirement(prunaEdit) {
  const image = "Choose a source image";
  if (panel === "edit" || panel === "i2i") {
    const media = panel === "edit" ? editMedia : i2iMedia;
    return media?.isBusy() ? "Preparing image…" : media?.hasSource() ? "" : image;
  }
  if (panel === "qwen" && !qwenMedia?.ready()) return image;
  if (panel === "character" && !characterReady()) {
    if (!characterProfiles.ready()) return "Choose a character";
    if (!characterMedia?.hasSource()) return image;
    return characterMedia.isBusy() ? "Preparing image…" : "Check the vision model";
  }
  if (panel === "character-swap") {
    if (!bootstrap.catalog.characterSwapModels) return "Check character models";
    if (!swapMedia?.hasSource()) return image;
    if (settings.upsamplePrompt && bootstrap.catalog.characterSwapUpsamplerError) return "Check the prompt upsampler";
    if (swapMedia.isBusy() || swapReferences.isBusy()) return "Preparing images…";
    if (!swapProfiles.ready()) return "Choose a character";
  }
  if (panel === "video") {
    if (!continuationSource) {
      if (videoMedia?.isBusy()) return "Preparing input…";
      if (settings.mode === "ref2va" && settings.characterProfileId && !swapProfiles.ready()) return "Check the character";
      if (!videoMedia?.hasSource()) return settings.mode === "ref2va" ? "Check references" : settings.mode === "t2va" ? "Check video models" : "Choose a first frame";
    }
    if (enhancementEnabled() && !pinnedPrompts.has(workspace.id) && !videoModelAvailable()) return "Check the Enhance model";
  }
  if (panel === "post") return postMedia.requirement();
  if (panel === "video-edit") return videoEdit.requirement();
  if (panel === "pruna") {
    if (prunaMissing().length) return "Check models in Advanced";
    if (prunaEdit && !prunaMedia.ready()) return image;
  }
  return "";
}

function syncButtons() {
  videoEdit?.placePlayers(panel === "video-edit" && !job && !previewUrl);
  $("#shutdown").disabled = shuttingDown || stopped;
  workflowSelect.disabled = shuttingDown || stopped;
  syncAutoApprove();
  compareToggle.disabled = shuttingDown || stopped;
  syncImageComparison();
  if (stopped) {
    generateButton.removeAttribute("data-working");
    generateButton.removeAttribute("data-queued");
    for (const id of ["#generate", "#accept", "#animate", "#deny", "#cancel", "#connection", "#continue-video", "#send-preview"]) $(id).disabled = true;
    if ($("#send-preview-options").matches(":popover-open")) $("#send-preview-options").hidePopover();
    return;
  }
  if (panel === "character" && settings) {
    const size = characterMedia?.outputSize(settings.photoRemixMP);
    const output = $("#photo-remix-output-size");
    const label = size ? `${size.width} × ${size.height} px` : "Attach a photo to see the output size.";
    if (output.value !== label) output.value = label;
  }
  const prunaEdit = workspace.mode === "edit";
  const source = selectedVideoSource();
  continueVideo.disabled = !source || !bootstrap?.catalog || shuttingDown;
  const sourceHint = $("#continue-video-source");
  const sourceName = source?.filename || "Approve a video with at least 39 frames to continue.";
  if (sourceHint.textContent !== sourceName) sourceHint.textContent = sourceHint.title = sourceName;
  sourceHint.hidden = !!source && !continuationSource;
  const missingActiveNode = renderOptionalNodeNotice();
  $("#swap-to-video-edit").hidden = panel !== "character-swap" || !swapProfiles?.ready();
  const reason = !bootstrap?.catalog || isModelBlocked() || starting ? ""
    : missingActiveNode ? "Set up missing nodes" : generationRequirement(prunaEdit);
  generateButton.disabled = !bootstrap?.catalog || isModelBlocked() || starting || !!reason;
  const hint = $("#generate-hint");
  if (hint.textContent !== reason) hint.textContent = reason;
  hint.hidden = !reason;
  $("#save-lora-preset").disabled = !settings;
  $("#save-character-preset").disabled = characterTab.hidden || !settings?.characterEnabled;
  const openingImage = isMaskWorkspace() && editMedia?.isLoading();
  const working = !!(openingImage || starting) && !shuttingDown;
  const queued = queueFeedbackTimer !== undefined && !working && !shuttingDown;
  generateButton.toggleAttribute("data-working", working);
  generateButton.toggleAttribute("data-queued", queued);
  const action = openingImage ? "Opening image…"
    : starting ? (isMaskWorkspace() && editMedia?.isBusy() ? "Creating mask…" : "Adding…")
    : queued ? "Added to queue"
    : continuationSource ? (videoDirector.takes() > 1 ? `Continue · ${videoDirector.takes()} takes` : "Continue")
    : panel === "video" && videoDirector.takes() > 1 ? `Queue ${videoDirector.takes()} takes`
    : jobs.some((entry) => !terminal.has(entry.state.status)) ? "Add to queue"
    : panel === "video" ? "Generate video"
    : panel === "video-edit" ? "Edit video"
    : panel === "post" ? `Process ${settings?.post.mediaType || "image"}`
    : panel === "character-swap" ? "Swap character"
    : workspace.task === "edit" ? "Edit image" : "Generate image";
  if (generateLabel.textContent !== action) {
    generateLabel.textContent = action;
    playGlassCue(generateLabel, [{ opacity: .4, translate: "0 5px" }, {}], 220);
    playGlassCue(generateIcon, [{ opacity: .5, scale: .8, rotate: working ? "-32deg" : "32deg" }, {}], 240);
  }
  const canceling = job && !terminal.has(job.state.status) && (job.canceling || job.cancelRequested);
  const reviewBusy = deciding || sendingPreview || canceling || shuttingDown || reviewPhase(job);
  $("#accept").disabled = reviewBusy || !approval;
  $("#plan-regenerate").hidden = !approval || !sequenceBuilder.canRegenerate(job?.id);
  $("#plan-regenerate").disabled = reviewBusy;
  $("#deny").disabled = reviewBusy || !approval;
  $("#animate").hidden = job?.panel !== "generation" || !approval?.animationPrompt || approval.images?.[0]?.media_type !== "image";
  $("#animate").disabled = reviewBusy;
  $("#animate-label").textContent = animatingJob && job === animatingJob ? "Copying first frame…" : "Animate";
  const preview = transferablePreview();
  const savedVideo = panel === "video" && job?.panel === "video" && jobState === "saved" && preview?.media_type === "video";
  $("#open-soundtrack").hidden = !savedVideo || !!job?.state.originalVideo;
  $("#open-soundtrack").disabled = reviewBusy;
  $("#compare-audio").hidden = !job?.state.originalVideo || !(savedVideo || approval);
  $("#send-preview").hidden = !preview;
  $("#send-preview").disabled = reviewBusy;
  $("#send-preview-label").textContent = sendingPreview ? "Sending…" : "Send to";
  $("#send-to-edit").hidden = preview?.media_type !== "image";
  $("#send-to-video-edit").hidden = preview?.media_type !== "video";
  $("#send-to-video").hidden = preview?.media_type !== "image" || !["generation", "edit", "character"].includes(queuedWorkspace(job)?.task ?? job.panel);
  $("#review-toolbar").hidden = !preview && !approval;
  if ((!preview || reviewBusy) && $("#send-preview-options").matches(":popover-open")) $("#send-preview-options").hidePopover();
  $("#approval-actions").hidden = !approval;
  $("#cancel").hidden = !["running", "queued"].includes(jobState);
  $("#cancel").disabled = !!(job?.canceling || job?.cancelRequested);
}

function loraChannel(label, lora, key) {
  const profile = settings;
  const name = `${label} of ${basename(lora.name)}`;
  const channel = document.createElement("div");
  channel.className = key === "strengthClip" ? "lora-channel clip-strength" : "lora-channel";
  const caption = document.createElement("span");
  caption.textContent = label;
  const slider = document.createElement("input");
  const incrementsPerUnit = 20;
  const step = 1 / incrementsPerUnit;
  Object.assign(slider, { type: "range", className: "lora-slider", min: -4, max: 2, step, value: lora[key] });
  slider.setAttribute("aria-label", name);
  const value = document.createElement("button");
  value.type = "button"; value.className = "lora-value";
  value.setAttribute("aria-label", `Edit ${name}`);

  function showStrength(strength = lora[key]) {
    const displayed = Number(strength.toPrecision(15));
    value.textContent = displayed;
    value.title = `Double-click to edit ${displayed}`;
    slider.setAttribute("aria-valuetext", displayed);
    slider.style.setProperty("--lora-position", `${(slider.valueAsNumber + 4) / 6 * 100}%`);
  }
  let drag;
  function finishDrag(canceled = false) {
    const previous = lora[key], strength = drag.strength;
    drag = null;
    if (!canceled && strength !== undefined && settings === profile) lora[key] = strength;
    slider.step = step;
    slider.value = lora[key];
    showStrength();
    if (settings === profile && lora[key] !== previous) saveSettings();
  }
  slider.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary || drag) return;
    drag = { id: event.pointerId };
    slider.step = "any";
  });
  slider.addEventListener("input", () => {
    const strength = Math.round(slider.valueAsNumber * incrementsPerUnit) / incrementsPerUnit;
    if (drag) drag.strength = strength;
    else lora[key] = strength;
    showStrength(strength);
  });
  slider.addEventListener("change", () => {
    if (drag) finishDrag();
    else if (settings === profile) saveSettings();
  });
  slider.addEventListener("pointerup", (event) => {
    if (drag?.id !== event.pointerId) return;
    const released = drag;
    // A click without movement may release the pointer without a change event.
    requestAnimationFrame(() => { if (drag === released) finishDrag(); });
  });
  slider.addEventListener("lostpointercapture", (event) => { if (drag?.id === event.pointerId) finishDrag(); });
  slider.addEventListener("pointercancel", (event) => { if (drag?.id === event.pointerId) finishDrag(true); });

  function editStrength() {
    const editor = document.createElement("input");
    Object.assign(editor, { type: "number", className: "lora-editor", min: -100, max: 100, step: "any", required: true, value: lora[key] });
    editor.setAttribute("aria-label", name);
    editor.setAttribute("aria-description", "Press Enter to apply or Escape to cancel.");
    editor.title = "Enter a strength from −100 to 100";
    const help = document.createElement("span");
    help.className = "lora-edit-help";
    help.setAttribute("aria-live", "polite");
    function updateHelp() {
      const invalid = !editor.validity.valid;
      const text = invalid ? "Use −100 to 100" : "Enter apply · Esc cancel";
      if (help.textContent !== text) help.textContent = text;
      editor.setAttribute("aria-invalid", String(invalid));
    }
    let editing = true;
    function finishEdit(commit, refocus) {
      if (!editing) return;
      editing = false;
      const changed = commit && editor.validity.valid && settings === profile && editor.valueAsNumber !== lora[key];
      if (changed) {
        lora[key] = editor.valueAsNumber;
        slider.value = lora[key];
        showStrength();
        saveSettings();
      }
      help.replaceWith(caption);
      editor.replaceWith(value);
      if (refocus) value.focus();
      if (changed) acknowledgeChoice(value);
    }
    editor.addEventListener("input", updateHelp);
    editor.addEventListener("blur", () => finishEdit(true, false));
    editor.addEventListener("keydown", (event) => {
      if (!["Enter", "Escape"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") finishEdit(false, true);
      else if (editor.validity.valid) finishEdit(true, true);
      else { updateHelp(); editor.select(); }
    });
    updateHelp();
    caption.replaceWith(help);
    value.replaceWith(editor);
    editor.focus();
    editor.select();
  }
  value.addEventListener("dblclick", editStrength);
  value.addEventListener("click", (event) => { if (event.detail === 0) editStrength(); });
  showStrength();
  channel.append(caption, slider, value);
  return channel;
}

const reorderableLora = ".lora-row, .adapter-row";
function moveLora(row, to) {
  const list = row.parentElement, from = [...list.children].indexOf(row);
  if (from === to || !list.children[to]) return;
  if (list.id === "lora-list") {
    settings.loras.splice(to, 0, ...settings.loras.splice(from, 1));
    saveSettings();
  }
  list.insertBefore(row, to < from ? list.children[to] : list.children[to].nextSibling);
  if (list.id !== "lora-list") list.dispatchEvent(new Event("input", { bubbles: true }));
}

document.addEventListener("keydown", (event) => {
  const row = event.target.closest(reorderableLora);
  if (!row || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
  event.preventDefault();
  const index = [...row.parentElement.children].indexOf(row);
  moveLora(row, index + (event.key === "ArrowUp" ? -1 : 1));
  event.target.focus();
});

document.addEventListener("pointerdown", (event) => {
  const row = event.target.closest(reorderableLora);
  if (!row || !event.isPrimary || event.button || event.target.closest("button, input, select, label, textarea")) return;
  const list = row.parentElement, rows = [...list.children];
  if (rows.length < 2) return;
  const from = rows.indexOf(row), start = event.clientY;
  const pane = list.closest(".plan-clips, .plan-setup");
  const scroll = pane && getComputedStyle(pane).overflowY === "auto" ? pane
    : list.closest(".inspector-content, #plan-body, dialog");
  const initialScroll = scroll.scrollTop;
  let y = start, to = from, frame, lifted = false;
  const listeners = new AbortController();
  const timer = setTimeout(() => {
    lifted = true;
    row.classList.add("lifted");
    update();
  }, 300);
  function update() {
    if (!row.isConnected || row.parentElement !== list || !row.offsetHeight) return finish(false);
    const bounds = scroll.getBoundingClientRect();
    if (y < bounds.top + 36) scroll.scrollTop -= 8;
    if (y > bounds.bottom - 36) scroll.scrollTop += 8;
    const delta = y - start + scroll.scrollTop - initialScroll;
    row.style.translate = `0 ${delta}px`;
    const center = row.offsetTop + row.offsetHeight / 2 + delta;
    const next = rows.filter((other) => other !== row && other.offsetTop + other.offsetHeight / 2 < center).length;
    if (next !== to) {
      to = next;
      const gap = rows[1].offsetTop - rows[0].offsetTop - rows[0].offsetHeight;
      rows.forEach((other, index) => {
        if (other === row) return;
        const shift = index > from && index <= to ? -1 : index < from && index >= to ? 1 : 0;
        other.style.translate = `0 ${shift * (row.offsetHeight + gap)}px`;
      });
    }
    frame = requestAnimationFrame(update);
  }
  function finish(commit) {
    listeners.abort();
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    if (row.hasPointerCapture(event.pointerId)) row.releasePointerCapture(event.pointerId);
    if (!lifted) return;
    row.classList.remove("lifted");
    for (const other of rows) other.style.removeProperty("translate");
    if (commit && row.parentElement === list) moveLora(row, to);
  }
  row.setPointerCapture(event.pointerId);
  const options = { signal: listeners.signal };
  row.addEventListener("pointermove", (move) => {
    y = move.clientY;
    if (!lifted && Math.abs(y - start) > 6) finish(false);
  }, options);
  row.addEventListener("pointerup", (release) => {
    if (lifted) {
      y = release.clientY;
      cancelAnimationFrame(frame);
      update();
    }
    finish(true);
  }, options);
  row.addEventListener("lostpointercapture", () => finish(false), options);
  window.addEventListener("blur", () => finish(false), options);
  document.addEventListener("keydown", (key) => {
    if (key.key === "Escape") { key.preventDefault(); finish(false); }
  }, options);
});

function renderLoras() {
  const list = $("#lora-list");
  list.replaceChildren();
  settings.loras.forEach((lora) => {
    const missing = bootstrap.catalog && !bootstrap.catalog.loras.some((name) => normalized(name) === normalized(lora.name));
    const row = document.createElement("div");
    row.className = `lora-row${lora.enabled ? "" : " off"}${missing ? " missing" : ""}`;
    const toggle = document.createElement("label");
    toggle.className = "switch";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = lora.enabled;
    checkbox.setAttribute("aria-label", `Enable ${basename(lora.name)}`);
    checkbox.addEventListener("change", () => {
      lora.enabled = checkbox.checked;
      row.classList.toggle("off", !lora.enabled);
      countLoras(); saveSettings();
    });
    toggle.append(checkbox, document.createElement("span"));
    const name = document.createElement("button"); name.type = "button";
    name.className = "lora-name";
    name.textContent = basename(lora.name);
    name.title = `Replace ${lora.name}` + (missing ? "\nNot found in ComfyUI" : "");
    name.setAttribute("aria-label", `Replace ${basename(lora.name)}`);
    name.addEventListener("click", () => openLoraPicker(lora));
    const remove = document.createElement("button");
    remove.type = "button"; remove.className = "remove-lora"; remove.textContent = "×";
    remove.setAttribute("aria-label", `Remove ${basename(lora.name)}`);
    remove.addEventListener("click", () => { settings.loras.splice(settings.loras.indexOf(lora), 1); renderLoras(); saveSettings(); });
    const heading = document.createElement("div"); heading.className = "lora-row-heading";
    heading.append(toggle, name, loraWords(lora.name), remove);
    const weights = document.createElement("div"); weights.className = "lora-weights";
    weights.append(loraChannel("Model strength", lora, "strength"));
    if (panel !== "character-swap" && lora.strengthClip !== null) weights.append(loraChannel("CLIP strength", lora, "strengthClip"));
    row.append(heading, weights); list.append(row);
  });
  if (!settings.loras.length) {
    const empty = document.createElement("div"); empty.className = "lora-empty";
    empty.textContent = workspace.task === "character" ? "No additional LoRAs" : "No LoRAs"; list.append(empty);
  }
  countLoras();
  renderLoraPresets();
}
function countLoras() {
  const enabled = settings.loras.filter((item) => item.enabled).length;
  $("#lora-count").textContent = `${enabled}/${settings.loras.length}`;
  $("#add-lora").disabled = settings.loras.length >= loraStackLimit();
  setTabEnabled("loras", enabled > 0, "LoRAs");
}

function validLoraStack(loras) {
  return Array.isArray(loras) && loras.length <= loraStackLimit() && loras.every((item) => item && typeof item.name === "string"
    && typeof item.enabled === "boolean" && Number.isFinite(item.strength) && Math.abs(item.strength) <= 100
    && (item.strengthClip == null || (Number.isFinite(item.strengthClip) && Math.abs(item.strengthClip) <= 100)));
}

function renderLoraPresets() {
  const select = $("#lora-preset");
  select.replaceChildren(new Option("Custom", ""));
  for (const preset of loraPresets()) select.append(new Option(preset.name, preset.name));
  if (!loraPresets().some((preset) => preset.name === loraPresetName)) loraPresetName = "";
  select.value = loraPresetName;
  syncLoraPreset();
}

function syncLoraPreset() {
  const preset = loraPresets().find((item) => item.name === loraPresetName);
  const select = $("#lora-preset");
  const modified = preset && JSON.stringify(preset.loras) !== JSON.stringify(settings.loras);
  if (preset && select.selectedOptions[0]) select.selectedOptions[0].textContent = preset.name + (modified ? " *" : "");
  select.title = modified ? "Unsaved LoRA changes" : "LoRA preset";
  $("#delete-lora-preset").disabled = !preset;
}

function presetError(id, message = "") {
  const element = $(id);
  element.textContent = message; element.hidden = !message;
}

async function changePreset(form, errorId, change, render) {
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  const activeWorkspace = workspace;
  const dialog = form.closest("dialog");
  button.disabled = true;
  presetError(errorId);
  try {
    await requestPresets(change);
    if (workspace === activeWorkspace && bootstrap) {
      render();
      dialog.close();
    }
  } catch (failure) {
    if (workspace === activeWorkspace && dialog.open) presetError(errorId, failure.message);
  } finally {
    button.disabled = false;
  }
}

function videoPresets() {
  return [...bootstrap.presets.filter((item) => item.mode === settings.mode), ...(savedPresets.enhance || [])];
}

const enhancePresetContext = () => panel === "video"
  ? { prefix: "video", scope: "enhance", path: "enhancePreset", select: "#video-enhance-preset" }
  : { prefix: "image", scope: "image-enhance", path: "lm.preset", select: "#system-preset" };

function syncEnhancePresetActions() {
  const { prefix, scope, path } = enhancePresetContext();
  const editable = (savedPresets[scope] || []).some((preset) => preset.id === get(path));
  $(`#${prefix}-enhance-edit`).disabled = $(`#${prefix}-enhance-delete`).disabled = !editable;
}

function renderEnhancePresets() {
  const { scope, path, select } = enhancePresetContext();
  const video = panel === "video";
  const presets = video ? [...videoPresets(), { id: "", name: "No preset" }]
    : [...bootstrap.presets, ...(savedPresets[scope] || []), { id: "custom", name: "Custom" }];
  const selected = presets.find((preset) => preset.id === get(path)) || (video ? presets[0] : presets.at(-1));
  set(path, selected.id);
  $(select).replaceChildren(...presets.map((item) => new Option(item.name, item.id)));
  $(select).value = selected.id;
  if (!video && selected.text) settings.lm.systemPrompt = $("#system-prompt").value = selected.text;
  syncEnhancePresetActions();
}

const imageModelKey = ({ host = "127.0.0.1", port = 1234 } = {}) => new URLSearchParams({ host, port }).toString();

function renderImageModels() {
  const { lm } = settings;
  const discovery = imageModelDiscovery?.key === imageModelKey(lm) ? imageModelDiscovery : null;
  const models = discovery?.models || [];
  const select = $("#image-enhance-model");
  select.replaceChildren(
    ...(!lm.model ? [new Option("Choose a model", "")] : models.includes(lm.model) ? [] : [new Option(lm.model, lm.model)]),
    ...models.map((model) => new Option(model, model)),
  );
  select.value = lm.model;
  $("#image-model-refresh").disabled = !!discovery?.loading;
  const status = discovery?.loading ? "Finding models…" : discovery?.error
    || (discovery && !models.length ? "No models found. Start the LM Studio Local Server and refresh models." : "");
  const notice = $("#image-model-status");
  notice.textContent = status;
  notice.hidden = !status;
}

async function loadImageModels() {
  if (!bootstrap || !settings?.lmEnabled || !isImageEnhanceWorkspace() || pinnedPrompts.has(workspace.id)) return;
  const key = imageModelKey(settings.lm);
  if (imageModelDiscovery?.loading && imageModelDiscovery.key === key) return;
  const discovery = { key, loading: true };
  imageModelDiscovery = discovery;
  renderImageModels();
  try { ({ models: discovery.models } = await api(`/api/enhance/models?${key}`)); }
  catch (failure) { discovery.error = failure.message; }
  finally {
    discovery.loading = false;
    if (imageModelDiscovery === discovery && bootstrap && isImageEnhanceWorkspace()) renderImageModels();
  }
}

const currentVideoModelDiscovery = (values = settings) => videoModelDiscovery?.key === imageModelKey(values.lm) ? videoModelDiscovery : null;

function videoModelHasVision(values) {
  const { models = [], visionModels = [] } = currentVideoModelDiscovery(values) || {};
  return visionModels.includes(values.enhanceModel || models[0]);
}

function videoModelAvailable() {
  const { models = [] } = currentVideoModelDiscovery() || {};
  return settings.enhanceModel ? models.includes(settings.enhanceModel) : models.length > 0;
}

function renderVideoModels() {
  const { models = [], visionModels = [], loading } = currentVideoModelDiscovery() || {};
  $("#video-vision-refresh").disabled = !!loading;
  const select = $("#video-enhance-model");
  const label = (name, model) => visionModels.includes(model) ? `${name} · VL` : name;
  select.replaceChildren(new Option(label("Automatic", models[0]), ""), ...models.map((model) => new Option(label(model, model), model)));
  if (settings.enhanceModel && !models.includes(settings.enhanceModel)) {
    const missing = new Option(`${settings.enhanceModel} · unavailable`, settings.enhanceModel);
    missing.disabled = true;
    select.append(missing);
  }
  select.value = settings.enhanceModel;
}

async function loadVideoModels() {
  if (panel !== "video" || !bootstrap || !enhancementEnabled() || pinnedPrompts.has(workspace.id) || currentVideoModelDiscovery()?.loading) return;
  const key = imageModelKey(settings.lm);
  const discovery = { key, loading: true, connectionOptionsSupported: videoModelDiscovery?.connectionOptionsSupported };
  videoModelDiscovery = discovery;
  renderVideoModels();
  syncControls();
  try {
    const data = await api(`/api/video/vision-models?${key}`);
    Object.assign(discovery, data, {
      connectionOptionsSupported: data.connectionOptionsSupported === true,
      temperatureSupported: data.temperatureSupported === true,
      error: data.modelError,
    });
  }
  catch (failure) { discovery.error = failure.message; }
  finally {
    discovery.loading = false;
    if (panel === "video" && bootstrap && currentVideoModelDiscovery() === discovery) { renderVideoModels(); syncControls(); }
  }
}

$("#video-vision-refresh").addEventListener("click", loadVideoModels);
$("#image-model-refresh").addEventListener("click", loadImageModels);

function characterUsesImage(profile) {
  return !profile.describeImage || profile.useImageInKrea !== false;
}

function currentCharacterModels() {
  const key = imageModelKey(settings?.lm);
  return characterModelDiscovery?.key === key ? characterModelDiscovery : null;
}

function characterVisionReady() {
  const models = currentCharacterModels()?.models || [];
  return settings.visionModel ? models.includes(settings.visionModel) : models.length > 0;
}

function syncCharacterVisionStatus() {
  const discovery = currentCharacterModels();
  const status = $("#character-description-status");
  status.textContent = !bootstrap?.catalog ? "Connect to ComfyUI to describe the image."
    : !discovery || discovery.loading ? "Loading vision models…"
    : discovery.modelError || (!discovery.models.length ? "Make a vision model available in LM Studio."
      : !characterVisionReady() ? "Select an available vision model." : "");
  status.hidden = !status.textContent;
  $("#character-vision-refresh").disabled = !bootstrap?.catalog || !!discovery?.loading;
}

function renderCharacterVisionModels() {
  const models = currentCharacterModels()?.models || [];
  const select = $("#character-vision-model");
  select.replaceChildren(new Option("Automatic", ""), ...models.map((model) => new Option(model, model)));
  if (settings.visionModel && !models.includes(settings.visionModel)) {
    const unavailable = new Option(`${settings.visionModel} · unavailable`, settings.visionModel);
    unavailable.disabled = true;
    select.append(unavailable);
  }
  select.value = settings.visionModel;
}

async function loadCharacterModels() {
  if (panel !== "character" || !settings?.describeImage || !bootstrap?.catalog || currentCharacterModels()?.loading) return;
  const key = imageModelKey(settings.lm);
  const discovery = characterModelDiscovery = { key, models: [], loading: true };
  renderCharacterVisionModels();
  syncControls();
  try { Object.assign(discovery, await api(`/api/character/vision-models?${key}`)); }
  catch (failure) { discovery.modelError = failure.message; }
  finally {
    discovery.loading = false;
    if (panel === "character" && settings?.describeImage && bootstrap && currentCharacterModels() === discovery) {
      renderCharacterVisionModels();
      syncControls();
    }
  }
}

$("#character-vision-refresh").addEventListener("click", loadCharacterModels);

function characterReady() {
  return characterMedia?.hasSource() && !characterMedia.isBusy()
    && characterProfiles.ready() && (!settings.describeImage || characterVisionReady());
}

function syncCharacterLibrary() {
  const media = panel === "character" ? characterMedia : swapMedia;
  media.showLibrary(settings.gridEnabled);
  i2iMedia.refresh();
  if (settings.gridEnabled) void i2iMedia.loadLibrary();
}

function openEnhancePreset(edit) {
  const dialog = $("#enhance-preset-dialog");
  if ($("#enhance-preset-save").disabled) return;
  const { path, scope } = enhancePresetContext();
  const selected = (savedPresets[scope] || []).find((preset) => preset.id === get(path));
  if (edit && !selected) return;
  dialog.dataset.edit = edit ? selected.name : "";
  $("#enhance-preset-title .heading-label").textContent = edit ? "Edit Enhance preset" : "New Enhance preset";
  $("#enhance-preset-name").value = dialog.dataset.edit;
  const draft = panel === "video" ? videoPresets().find((preset) => preset.id === get(path))?.text : settings.lm.systemPrompt;
  $("#enhance-preset-text").value = edit ? selected.text : draft || "";
  presetError("#enhance-preset-error");
  dialog.showModal();
  $("#enhance-preset-name").focus();
  $("#enhance-preset-name").select();
}

for (const prefix of ["image", "video"]) {
  $(`#${prefix}-enhance-new`).addEventListener("click", () => openEnhancePreset(false));
  $(`#${prefix}-enhance-edit`).addEventListener("click", () => openEnhancePreset(true));
  $(`#${prefix}-enhance-delete`).addEventListener("click", () => {
    const { path, scope } = enhancePresetContext();
    const selected = (savedPresets[scope] || []).find((preset) => preset.id === get(path));
    if (!selected) return;
    $("#delete-enhance-preset-name").textContent = selected.name;
    presetError("#delete-enhance-preset-error");
    $("#delete-enhance-preset-dialog").showModal();
  });
}

$("#enhance-preset-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = $("#enhance-preset-name").value.trim(), text = $("#enhance-preset-text").value.trim();
  const errorId = "#enhance-preset-error";
  if (!name || !text) { presetError(errorId, "Enter a name and a system prompt."); return; }
  const id = `custom:${name.toLowerCase()}`;
  const previous = $("#enhance-preset-dialog").dataset.edit;
  const { scope, path } = enhancePresetContext();
  const reserved = scope === "image-enhance" && name.toLowerCase() === "custom";
  const duplicate = [...bootstrap.presets, ...(savedPresets[scope] || []).filter((item) => item.name !== previous)]
    .some((item) => item.name.toLowerCase() === name.toLowerCase());
  if (reserved || duplicate) { presetError(errorId, "Choose a different name for your preset."); return; }
  const change = { action: previous ? "edit" : "save", scope, ...(previous ? { name: previous } : {}), preset: { id, name, text } };
  void changePreset(event.currentTarget, errorId, change, () => {
    set(path, id); renderEnhancePresets(); saveSettings();
  });
});

$("#delete-enhance-preset-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const { scope } = enhancePresetContext();
  const name = $("#delete-enhance-preset-name").textContent;
  void changePreset(event.currentTarget, "#delete-enhance-preset-error", { action: "delete", scope, name }, () => {
    renderEnhancePresets(); saveSettings();
  });
});

function characterPresetValues(character) {
  return Object.fromEntries(CHARACTER_PRESET_KEYS.map((key) => [key, character[key]]));
}
function validCharacterPreset(character) {
  return character && CHARACTER_PRESET_KEYS.every((key) => key.startsWith("ignore_") ? typeof character[key] === "boolean"
    : typeof character[key] === "string" && character[key].length <= 100_000)
    && ["prepend_exact", "model_integrates"].includes(character.identity_mode)
    && ["natural_language", "hybrid", "booru_tags"].includes(character.output_style)
    && ["balanced", "precise_reconstruction"].includes(character.prompt_detail);
}
function renderCharacterPresets() {
  const select = $("#character-preset");
  select.replaceChildren(new Option("Custom", ""));
  for (const preset of characterPresets()) select.append(new Option(preset.name, preset.name));
  if (!characterPresets().some((preset) => preset.name === characterPresetName)) characterPresetName = "";
  select.value = characterPresetName;
  syncCharacterPreset();
}
function syncCharacterPreset() {
  const preset = characterPresets().find((item) => item.name === characterPresetName);
  const select = $("#character-preset");
  const modified = preset && JSON.stringify(preset.character) !== JSON.stringify(characterPresetValues(settings.character));
  if (preset && select.selectedOptions[0]) select.selectedOptions[0].textContent = preset.name + (modified ? " *" : "");
  select.title = modified ? "Unsaved character changes" : "Character Preset";
  $("#delete-character-preset").disabled = !preset;
}

$("#character-preset").addEventListener("change", (event) => {
  characterPresetName = event.target.value;
  const preset = characterPresets().find((item) => item.name === characterPresetName);
  if (preset) Object.assign(settings.character, characterPresetValues(preset.character));
  store("characterPreset", characterPresetName);
  renderForm(); saveSettings();
});

function renderVideoSettingsPresets(name = "") {
  const select = $("#video-settings-preset");
  select.replaceChildren(new Option("Custom", ""), ...videoSettingsPresets().map(item => new Option(item.name, item.name)));
  select.value = name;
  syncVideoSettingsPreset();
}

function syncVideoSettingsPreset() {
  const select = $("#video-settings-preset");
  const current = videoPresetSettings(settings);
  const keys = Object.keys(current);
  const matches = videoSettingsPresets().filter(item => keys.every(key => item.settings[key] === current[key]));
  if (!matches.some(item => item.name === select.value)) select.value = matches[0]?.name || "";
  $("#delete-video-settings-preset").disabled = !select.value;
}

$("#video-settings-preset").onchange = event => {
  const preset = videoSettingsPresets().find(item => item.name === event.target.value);
  $("#delete-video-settings-preset").disabled = !preset;
  if (preset) videoMedia.applyProfile(videoPresetSettings(preset.settings));
};
$("#save-video-settings-preset").onclick = () => openSavePreset("video-settings");
$("#delete-video-settings-preset").onclick = () => openDeletePreset("video-settings");

function updatePresetSaveLabel() {
  const name = $("#lora-preset-name").value.trim().toLowerCase();
  const presets = presetKind === "lora" ? loraPresets() : savedPresets[presetKind] || [];
  $("#confirm-save-lora-preset").textContent = presets.some((preset) => preset.name.toLowerCase() === name) ? "Update preset" : "Save preset";
}

const presetLabel = { lora: "LoRA", character: "character", finish: "Photo Finish", "video-settings": "video settings" };
function selectedPresetName(kind) {
  if (kind === "video-settings") return $("#video-settings-preset").value;
  if (kind === "finish") {
    const selected = finishEditor().querySelector("[data-finish-preset]").value;
    return selected.startsWith("user:") ? selected.slice("user:".length) : "";
  }
  return kind === "character" ? characterPresetName : loraPresetName;
}

$("#lora-preset").addEventListener("change", (event) => {
  loraPresetName = event.target.value;
  const preset = loraPresets().find((item) => item.name === loraPresetName);
  if (preset) settings.loras = structuredClone(preset.loras);
  store("loraPreset", loraPresetName);
  renderLoras(); saveSettings();
});
function openSavePreset(kind) {
  if ($("#confirm-save-lora-preset").disabled) return;
  presetKind = kind;
  $("#save-preset-title .heading-label").textContent = `Save ${presetLabel[kind]} preset`;
  $("#lora-preset-name").value = selectedPresetName(kind);
  presetError("#save-preset-error"); updatePresetSaveLabel();
  $("#save-preset-dialog").showModal(); $("#lora-preset-name").focus(); $("#lora-preset-name").select();
}
$("#save-lora-preset").addEventListener("click", () => openSavePreset("lora"));
$("#save-character-preset").addEventListener("click", () => openSavePreset("character"));
$("#lora-preset-name").addEventListener("input", () => { presetError("#save-preset-error"); updatePresetSaveLabel(); });
$("#save-preset-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const name = $("#lora-preset-name").value.trim();
  if (!name || name.length > 80) { presetError("#save-preset-error", "Enter a name of up to 80 characters."); return; }
  if (presetKind === "video-settings") {
    const preset = { name, settings: videoPresetSettings(settings) };
    void changePreset(event.currentTarget, "#save-preset-error", { action: "save", scope: presetKind, preset }, () => renderVideoSettingsPresets(name));
    return;
  }
  if (presetKind === "finish") {
    const key = name.toLowerCase();
    if (key === "custom" || finishPresets().some((preset) => !preset.value.startsWith("user:") && preset.name.toLowerCase() === key)) {
      presetError("#save-preset-error", "Choose a name different from the included presets.");
      return;
    }
    const finish = get(finishPath());
    const invalid = bootstrap.finishFields.find(({ key, min, max }) => !Number.isFinite(finish[key]) || finish[key] < min || finish[key] > max);
    if (invalid) { presetError("#save-preset-error", `Enter a valid ${invalid.label.toLowerCase()} before saving.`); return; }
    const preset = { name, finish: Object.fromEntries(bootstrap.finishFields.map(({ key }) => [key, finish[key]])) };
    void changePreset(event.currentTarget, "#save-preset-error", { action: "save", scope: "finish", preset }, () => {
      store("finishPreset", `user:${name}`); renderFinishPresets();
    });
    return;
  }
  const character = presetKind === "character";
  if (!(character ? validCharacterPreset(settings.character) : validLoraStack(settings.loras))) { presetError("#save-preset-error", character ? "Enter valid character settings before saving." : "Enter valid LoRA strengths before saving."); return; }
  const preset = character ? { name, character: characterPresetValues(settings.character) } : { name, loras: structuredClone(settings.loras) };
  void changePreset(event.currentTarget, "#save-preset-error", { action: "save", scope: character ? "character" : loraPresetScope(), preset }, () => selectSavedPreset(character, name));
});
function openDeletePreset(kind) {
  if ($('#delete-preset-form button[type="submit"]').disabled) return;
  presetKind = kind;
  const name = selectedPresetName(kind);
  if (!name) return;
  $("#delete-preset-title .heading-label").textContent = `Delete ${presetLabel[kind]} preset`;
  $("#delete-preset-name").textContent = name;
  presetError("#delete-preset-error"); $("#delete-preset-dialog").showModal();
}
$("#delete-lora-preset").addEventListener("click", () => openDeletePreset("lora"));
$("#delete-character-preset").addEventListener("click", () => openDeletePreset("character"));
$("#delete-preset-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (presetKind === "video-settings") {
    void changePreset(event.currentTarget, "#delete-preset-error", { action: "delete", scope: presetKind, name: selectedPresetName(presetKind) }, renderVideoSettingsPresets);
    return;
  }
  if (presetKind === "finish") {
    void changePreset(event.currentTarget, "#delete-preset-error", { action: "delete", scope: "finish", name: selectedPresetName("finish") }, () => {
      store("finishPreset", ""); renderFinishPresets();
    });
    return;
  }
  const character = presetKind === "character";
  const name = character ? characterPresetName : loraPresetName;
  void changePreset(event.currentTarget, "#delete-preset-error", { action: "delete", scope: character ? "character" : loraPresetScope(), name }, () => selectSavedPreset(character, ""));
});

function selectSavedPreset(character, name) {
  if (character) { characterPresetName = name; store("characterPreset", name); renderCharacterPresets(); }
  else { loraPresetName = name; store("loraPreset", name); renderLoraPresets(); }
}

setupLoraPicker(api, (name) => {
  const { loras, loraChoices } = bootstrap.catalog;
  for (const list of [loras, loraChoices]) {
    const index = list?.indexOf(name);
    if (index >= 0) list.splice(index, 1);
  }
  for (const row of $$(".adapter-row")) {
    if (row.dataset.name === name) row.querySelector(".adapter-name span").textContent = "Missing · " + basename(name);
  }
  if (panel === "character") characterProfiles.refreshLoras();
  renderLoras();
  syncButtons();
}, syncSelectionIndicator);

function openLoraPicker(lora = null) {
  if (!bootstrap?.catalog) { error("Connect to ComfyUI to view available LoRAs."); return; }
  pickLora(bootstrap.catalog.loraChoices ?? bootstrap.catalog.loras ?? [], lora?.name, (name) => {
    const index = lora ? settings.loras.indexOf(lora) : settings.loras.length;
    if (lora) lora.name = name;
    else settings.loras.push({ name, enabled: true, strength: 1, strengthClip: null });
    renderLoras(); saveSettings();
    const selectedRow = $("#lora-list").children[index];
    if (selectedRow) {
      acknowledgeChoice(selectedRow);
      if (lora) selectedRow.querySelector(".lora-name").focus();
    }
  });
}

const finishPath = () => panel === "post" ? "post.finish" : "finish";
const finishEditor = () => $(`[data-finish-settings="${finishPath()}"]`);

const finishDefaults = () => panel === "post" ? bootstrap.defaults.post.finish : bootstrap.defaults.finish;

function finishPresets() {
  return [
    { name: "Workflow default", finish: finishDefaults(), value: "default" },
    ...(bootstrap.finishPresets || []).map((preset) => ({ ...preset, value: `builtin:${preset.name}` })),
    ...(savedPresets.finish || []).map((preset) => ({ ...preset, value: `user:${preset.name}` })),
  ];
}

function renderFinishPresets() {
  const select = finishEditor().querySelector("[data-finish-preset]");
  select.replaceChildren(new Option("Custom", ""));
  for (const { name, value } of finishPresets()) select.append(new Option(name, value));
  const selected = read("finishPreset");
  if ([...select.options].some((option) => option.value === selected)) select.value = selected;
  syncFinishPreset();
}

function syncFinishPreset() {
  const editor = finishEditor(), select = editor.querySelector("[data-finish-preset]");
  if (!select || !bootstrap) return;
  const preset = finishPresets().find(({ value }) => value === select.value);
  const modified = preset && bootstrap.finishFields.some(({ key }) => preset.finish[key] !== get(`${finishPath()}.${key}`));
  if (preset) select.selectedOptions[0].textContent = preset.name + (modified ? " *" : "");
  select.title = modified ? "Modified finish settings" : "Finish preset";
  editor.querySelector("[data-finish-delete]").disabled = !preset?.value.startsWith("user:");
}

function buildFinishControls() {
  const editor = finishEditor();
  if (editor.children.length) return;
  const path = editor.dataset.finishSettings;
  editor.append($("#finish-editor-template").content.cloneNode(true));
  for (const input of editor.querySelectorAll("[data-finish-key]")) input.dataset.setting = `${path}.${input.dataset.finishKey}`;
  for (const field of bootstrap.finishFields) {
    const row = document.createElement("div"); row.className = "finish-field";
    const label = document.createElement("label"); label.textContent = field.label;
    const slider = document.createElement("input");
    slider.type = "range"; slider.id = `${path.replace(".", "-")}-${field.key}`;
    Object.assign(slider, { min: field.min, max: field.max, step: field.step });
    slider.dataset.setting = `${path}.${field.key}`;
    label.htmlFor = slider.id;
    const numeric = slider.cloneNode();
    numeric.removeAttribute("id");
    numeric.type = "number";
    numeric.setAttribute("aria-label", `${field.label} value`);
    row.append(label, slider, numeric);
    const group = ["effect_strength", "exposure", "contrast", "vibrance", "warmth"].includes(field.key) ? "[data-finish-tone]" : "[data-finish-texture]";
    editor.querySelector(group).append(row);
  }
  function syncFinishEditor(selected) {
    for (const field of editor.querySelectorAll("[data-setting]")) setControl(field, get(field.dataset.setting));
    store("finishPreset", selected);
    renderFinishPresets();
    saveSettings();
  }
  editor.querySelector("[data-finish-preset]").addEventListener("change", (event) => {
    const selected = event.target.value, preset = finishPresets().find(({ value }) => value === selected);
    if (preset) {
      for (const { key } of bootstrap.finishFields) set(`${path}.${key}`, preset.finish[key]);
    }
    syncFinishEditor(selected);
  });
  editor.querySelector("[data-finish-reset]").addEventListener("click", () => {
    const neutral = { ...finishDefaults() };
    for (const { key } of bootstrap.finishFields) neutral[key] = 0;
    set(path, neutral);
    syncControls();
    syncFinishEditor("");
  });
  editor.querySelector("[data-finish-save]").addEventListener("click", () => openSavePreset("finish"));
  editor.querySelector("[data-finish-delete]").addEventListener("click", () => openDeletePreset("finish"));
}

function clearPreviewVideo() {
  const audio = $("#preview-audio");
  if (audio.hasAttribute("src")) { audio.pause(); audio.removeAttribute("src"); audio.load(); }
  $("#dialogue-preview").hidden = true;
  const player = $("#preview-video");
  player.pause();
  if (player.hasAttribute("src")) { player.removeAttribute("src"); player.load(); }
  player.hidden = true;
}

function showImage(url, mediaType = "image") {
  if (previewUrl === url) return;
  previewUrl = url;
  showPreviewMediaInfo();
  const video = mediaType === "video";
  if (mediaType === "audio") {
    clearPreviewVideo();
    $("#dialogue-preview").hidden = false;
    $("#preview-audio").src = $("#download-dialogue").href = url;
  } else if (video) {
    const player = $("#preview-video");
    player.pause(); player.hidden = false; player.src = url; player.load();
  } else {
    clearPreviewVideo(); $("#preview-image").src = url;
  }
  $("#preview-image").hidden = video || mediaType === "audio";
  $("#empty-preview").hidden = true;
}

function showPreviewMediaInfo(width, height) {
  const detail = $("#preview-media-info");
  detail.hidden = !width || !height;
  detail.textContent = detail.hidden ? "" : `${width} × ${height}`;
}

function transferablePreview() {
  if (!previewUrl || !["approval", "saved"].includes(jobState)) return null;
  const original = job?.state.originalVideo;
  if (original && previewUrl === savedImageUrl(original)) return { ...original, url: previewUrl };
  return [approval?.images?.[0], job?.state?.images?.[0]].find((image) => image?.url === previewUrl && ["image", "video"].includes(image.media_type)) || null;
}

const imageView = { scale: 1, x: 0, y: 0, drag: null, ignoreClick: false };
const imageDialog = $("#image-dialog");
const largeImage = $("#large-image");
const previewImage = $("#preview-image");
const previewCanvas = $("#preview-canvas");
let metadataNotice, readingMetadata = false;
previewCanvas.addEventListener("dragover", (event) => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  previewCanvas.classList.add("metadata-drop");
});
previewCanvas.addEventListener("dragleave", (event) => {
  if (!previewCanvas.contains(event.relatedTarget)) previewCanvas.classList.remove("metadata-drop");
});
previewCanvas.addEventListener("drop", async (event) => {
  event.preventDefault();
  previewCanvas.classList.remove("metadata-drop");
  const file = event.dataTransfer.files[0];
  if (!file || readingMetadata || stopped || shuttingDown) return;
  readingMetadata = true;
  const notice = $("#metadata-notice");
  clearTimeout(metadataNotice);
  notice.hidden = false;
  notice.textContent = "Reading generation settings…";
  try {
    const entry = await readMediaSettings(file, workspace.id);
    const origin = queuedWorkspace(entry);
    if (!origin) throw new Error("Unsupported workflow.");
    inspectorSelection.set(origin.id, origin.panel === "video" ? "input" : "settings");
    await reuseSavedSettings(entry, origin);
    const needsInput = origin.task === "edit" || ["i2va", "ref2va"].includes(entry.settings.mode);
    notice.textContent = `Settings loaded · ${origin.name}` + (needsInput ? " · Check source media before generating." : "");
  } catch (failure) { notice.textContent = failure.message; }
  finally {
    readingMetadata = false;
    metadataNotice = setTimeout(() => { notice.hidden = true; }, 5400);
  }
});
const comparisonModule = await import("./image-compare.js").catch(() => null);
const imageComparison = comparisonModule?.createImageComparison({
  previewImage, previewCanvas: $("#preview-canvas"), largeImage, viewerViewport: $("#image-viewport"),
  overlays: [$("#preview-comparison"), $("#viewer-comparison")],
});

function syncImageComparison() {
  $("#compare-toggle-control").hidden = !imageComparison || (workspace.task !== "edit" && !job?.sourceImage);
  imageComparison?.update(previewImage.hidden ? "" : job?.sourceImage || "", compareToggle.checked);
}

compareToggle.checked = read(COMPARE_KEY) !== false;
compareToggle.addEventListener("change", () => {
  store(COMPARE_KEY, compareToggle.checked);
  syncImageComparison();
});

function renderImageView() {
  const limitX = Math.max(0, (largeImage.offsetWidth * imageView.scale - imageDialog.clientWidth) / 2);
  const limitY = Math.max(0, (largeImage.offsetHeight * imageView.scale - imageDialog.clientHeight) / 2);
  imageView.x = Math.max(-limitX, Math.min(limitX, imageView.x));
  imageView.y = Math.max(-limitY, Math.min(limitY, imageView.y));
  largeImage.style.transform = `translate(${imageView.x}px, ${imageView.y}px) scale(${imageView.scale})`;
  imageComparison?.layout();
  $("#image-zoom").textContent = `${Math.round(imageView.scale * 100)}%`;
  $("#zoom-out").disabled = imageView.scale <= 1;
  $("#zoom-in").disabled = imageView.scale >= 8;
}

function fitImageView() {
  imageView.scale = 1; imageView.x = 0; imageView.y = 0;
  renderImageView();
}

function zoomImageView(factor, clientX, clientY) {
  const next = Math.max(1, Math.min(8, imageView.scale * factor));
  const bounds = imageDialog.getBoundingClientRect();
  const x = clientX == null ? 0 : clientX - bounds.left - bounds.width / 2;
  const y = clientY == null ? 0 : clientY - bounds.top - bounds.height / 2;
  imageView.x = x - (x - imageView.x) * next / imageView.scale;
  imageView.y = y - (y - imageView.y) * next / imageView.scale;
  imageView.scale = next; renderImageView();
}

function openImageView() {
  if (!previewUrl || previewImage.hidden) return;
  largeImage.src = previewUrl;
  imageView.ignoreClick = false;
  imageDialog.showModal(); fitImageView();
}

function endImageDrag() {
  if (!imageView.drag) return;
  const { id, moved } = imageView.drag;
  imageView.ignoreClick = moved;
  imageView.drag = null; largeImage.classList.remove("dragging");
  if (largeImage.hasPointerCapture(id)) largeImage.releasePointerCapture(id);
}

previewImage.addEventListener("click", openImageView);
previewImage.addEventListener("load", ({ target }) => {
  if (!target.hidden) showPreviewMediaInfo(target.naturalWidth, target.naturalHeight);
});
previewImage.addEventListener("error", () => {
  if (job?.fromHistory && previewImage.getAttribute("src") === previewUrl) {
    error("This saved image is no longer available.", "#result-error");
    previewUrl = "";
    previewImage.hidden = true;
    $("#empty-preview").hidden = false;
    syncButtons();
  }
});
$("#preview-video").addEventListener("loadedmetadata", ({ target }) => {
  if (!target.hidden) showPreviewMediaInfo(target.videoWidth, target.videoHeight);
});
previewImage.addEventListener("keydown", (event) => {
  if (["Enter", " "].includes(event.key)) { event.preventDefault(); openImageView(); }
});
largeImage.addEventListener("load", fitImageView);
$("#zoom-in").addEventListener("click", () => zoomImageView(1.25));
$("#zoom-out").addEventListener("click", () => zoomImageView(0.8));
$("#zoom-fit").addEventListener("click", fitImageView);
imageDialog.addEventListener("wheel", (event) => {
  event.preventDefault(); zoomImageView(Math.exp(-event.deltaY * 0.002), event.clientX, event.clientY);
}, { passive: false });
largeImage.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  imageView.drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, moved: false };
  largeImage.setPointerCapture(event.pointerId); largeImage.classList.add("dragging");
});
largeImage.addEventListener("pointermove", (event) => {
  const drag = imageView.drag;
  if (!drag || drag.id !== event.pointerId) return;
  drag.moved ||= Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 3;
  imageView.x += event.clientX - drag.x; imageView.y += event.clientY - drag.y;
  drag.x = event.clientX; drag.y = event.clientY;
  renderImageView();
});
for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) largeImage.addEventListener(event, endImageDrag);
imageDialog.addEventListener("click", (event) => {
  if (imageView.ignoreClick) { imageView.ignoreClick = false; return; }
  if (event.target === imageDialog || event.target === $("#image-viewport")) imageDialog.close();
});
imageDialog.addEventListener("close", () => { endImageDrag(); imageView.ignoreClick = false; });
imageDialog.addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.target.matches(".comparison-range")) return;
  if (["+", "="].includes(event.key)) zoomImageView(1.25);
  else if (["-", "_"].includes(event.key)) zoomImageView(0.8);
  else if (event.key === "0") fitImageView();
  else if (event.key.startsWith("Arrow")) {
    if (event.key === "ArrowLeft") imageView.x -= 40;
    if (event.key === "ArrowRight") imageView.x += 40;
    if (event.key === "ArrowUp") imageView.y -= 40;
    if (event.key === "ArrowDown") imageView.y += 40;
    renderImageView();
  } else return;
  event.preventDefault();
});
window.addEventListener("resize", () => { if (imageDialog.open) renderImageView(); });

function setPreviewStatus(message) {
  for (const element of [$("#job-status"), $("#working-label")]) {
    if (element.textContent !== message) element.textContent = message;
  }
}

function updateStatus(state) {
  if (continuationSource && job?.id !== continuationSource.id) {
    const source = selectedVideoSource();
    if (source && source.id !== continuationSource.id) setContinuation(source);
  }
  videoDirector.highlight(job?.id, state, job?.panel === "video-edit");
  jobState = state.status;
  if (job && state.sourceImage) job.sourceImage = state.sourceImage;
  const stageLabels = {
    enhance_audio: "Enhancing audio", features: "Loading audio features", sound_model: "Loading MMAudio",
    "19:1": "Loading model", "19:13": "Loading text encoder", "19:4": "Loading VAE",
    "55": "Applying LoRAs", "36": "LM Studio is enhancing the prompt", "6": "Preparing prompt",
    "17": "Preparing negative prompt", "16": "Preparing KREA 2", "2": "Generating image",
    "3": "Decoding image", "48": "Applying photo finish", "47": "Preparing review", "69": "Saving output",
    "51": "LM Studio is describing the source", character_describe: "LM Studio is describing the source", resize: "Resizing source image", encode: "Encoding source image",
    dit: "Loading SeedVR2", upscale_vae: "Loading SeedVR2 VAE", upscale: "Upscaling", components: "Reading video frames",
    upscale_model: "Loading upscale model", upscale_resize: "Resizing upscaled image",
    scaled_video: "Reassembling video", video_effects: "Applying video effects", transitions: "Applying start and end transitions", colors: "Adjusting image", processed: "Processing media",
    h3_model: "Loading MiniMax H3", h3_clip: "Loading text encoder", h3_vae: "Loading video VAE", h3_audio_vae: "Loading audio VAE", h3_enhance: "Enhancing prompt…", h3_conditioning: "Preparing H3 prompt and first frame", h3_refmod_apply: "Applying visual RefMod", h3_sample: "Generating video and audio", h3_decode: "Decoding video", h3_audio: "Decoding audio", h3_loras: "Applying H3 LoRAs",
    h3_load_state: "Loading previous video and audio latents", h3_continue: "Preparing H3 continuation", h3_trim: "Removing repeated frames", h3_save_state: "Saving continuation state",
    h3_upscale_loader: "Loading H3 latent upscaler", h3_upscale: "Upscaling video latents",
    h3_encoder_headroom: "Preparing Qwen memory", h3_unload_encoder: "Unloading H3 text encoder",
    h3_identity_sam: "Loading SAM3", h3_identity_text: "Preparing person detection",
    h3_unload_model: "Unloading H3 before decoding",
    h3_derope_map: "Analyzing motion", h3_derope_stretch: "Expanding fast motion", h3_derope_recover: "Restoring clip timing",
    h3_rife: "Interpolating frames", h3_rife_timing: "Aligning playback", h3_take_timing: "Reading clip timing",
    pruna_model: "Loading image model", pruna_clip: "Loading text encoder", pruna_vae: "Loading image VAE", pruna_prompt: "Expanding prompt", pruna_conditioning: "Preparing image conditioning", pruna_refmod_image: "Reconstructing RefMod reference", pruna_refmod_apply: "Applying visual RefMod", pruna_sample: "Generating image", pruna_decode: "Decoding image",
    refmod_vae: "Loading H3 video VAE", refmod_extract: "Encoding photos", refmod_save: "Saving RefMod",
    source: "Loading source image", reference: "Loading reference image", reference_encode: "Encoding source image", reference_2_encode: "Encoding reference image", crop: "Preparing edit area", composite: "Blending edit area",
  };
  const audioJob = job?.label === "Enhance audio";
  const editNode = String(state.node).split(".").at(-1);
  const editStage = job?.panel === "video-edit" && ({
    source: "Loading video", track: "Tracking subjects", describe: "Describing reference", describe_shots: "Describing shots",
    mask: "Preparing mask", reference: "Encoding references", encode: "Encoding video",
    sample: state.step ? "Rendering video" : "Starting H3 and rendering step 1", assemble: "Assembling clips",
    edit_segment: "Collecting H3 masks", composite: "Restoring original detail",
    decode: "Decoding video", decode_audio: "Decoding audio", retry: "Preparing shorter segments",
    "47": "Preparing review", "69": "Saving video",
  }[editNode] || "Editing video");
  const identityStage = /^swap_identity_/.test(state.node ?? "") ? "Preparing character references" : "";
  const referenceStage = /^h3_ref_image_\d+_detect$/.test(state.node) ? "Isolating the person with SAM3"
    : /^h3_ref_video_/.test(state.node) ? "Preparing video reference" : "";
  const voice = state.images?.[0]?.media_type === "audio";
  const labels = {
    idle: "",
    queued: state.position > 0 ? `Queued · position ${state.position}` : "Queued",
    running: editStage ? editStage + (state.steps ? ` · ${state.step} of ${state.steps}` : "…")
      : audioJob ? (state.steps ? `Enhancing audio · ${state.step} of ${state.steps}` : "Enhancing audio…") : state.steps ? `${job?.refmodCreation || identityStage ? "Encoding photos" : "Generating"} · ${state.step} of ${state.steps} steps`
      : identityStage || referenceStage || stageLabels[state.node] || (job?.refmodCreation ? "Preparing RefMod…" : "Preparing image…"),
    approval: "Awaiting approval",
    saved: state.originalVideo ? "Enhanced copy saved" : voice ? "Voice preview ready" : state.refmod ? "RefMod saved" : "Saved",
    discarded: "Discarded",
    canceled: "Canceled",
    failed: state.error || "Could not complete the image.",
    missing: "This job is no longer available in ComfyUI.",
    saving: "Saving output…", discarding: "Discarding output…", canceling: "Canceling…",
  };
  const canceling = (job?.canceling || job?.cancelRequested) && !terminal.has(jobState);
  const display = canceling ? "canceling" : reviewPhase(job) || jobState;
  const retry = state.retrySeconds && ["queued", "running"].includes(display) ? `VRAM retry · ${state.retrySeconds} s segments · ` : "";
  setPreviewStatus(retry + (labels[display] ?? "Preparing…"));
  $("#job-status").className = `job-status ${display}`;
  approval = state.approval || null;
  if (approval?.images?.[0] && !(state.originalVideo && $("#compare-audio [value=original]").checked)) showImage(approval.images[0].url, approval.images[0].media_type);
  if (state.images?.[0]) {
    $("#compare-audio [value=enhanced]").checked = true;
    showImage(state.images[0].url, state.images[0].media_type);
  }
  const running = display === "running";
  const waiting = display === "queued";
  $("#working-overlay").hidden = !!previewUrl || !(running || waiting || display === "saving" || display === "canceling");
  $("#working-spinner").hidden = !running && display !== "saving";
  const percent = progressPercent(state);
  $("#progress-track").hidden = !running;
  $("#progress-track").classList.toggle("indeterminate", percent === null);
  $("#progress-fill").style.width = `${percent ?? 25}%`;
  const badge = $("#preview-badge");
  const badgeLabel = {
    queued: "QUEUED", running: "GENERATING", approval: "AWAITING APPROVAL", saving: "SAVING", discarding: "DISCARDING",
    saved: voice ? "PREVIEW" : "SAVED", discarded: "DISCARDED", canceled: "CANCELED", canceling: "CANCELING", failed: "ERROR", missing: "ERROR",
  }[display] || "";
  if (badge.dataset.status !== display) badge.dataset.status = display;
  if (badge.textContent !== badgeLabel) badge.textContent = badgeLabel;
  $("#result-note").textContent = state.refmod ? refmodLabel(state.refmod) : state.images?.[0]?.filename || optimizeNote(approval?.images?.[0]);
  syncButtons(); updateElapsed();
}

function schedulePoll(delay = 1200) {
  clearTimeout(pollTimer);
  if (!shuttingDown && !stopped) pollTimer = setTimeout(poll, delay);
}
function notifyDesktop(entry, message) {
  if (!desktopNotifications || (!document.hidden && document.hasFocus()) || globalThis.Notification?.permission !== "granted") return;
  try {
    const alert = new Notification("Arcshift", {
      body: message, icon: "/favicon.svg", tag: `arcshift-${entry.id}-${entry.state.status}`, silent: true,
    });
    alert.onclick = () => { window.focus(); selectJob(entry.id); alert.close(); };
  } catch { /* Notification support can change while the queue is running. */ }
}

async function poll() {
  if (shuttingDown || stopped) return;
  if (polling) { schedulePoll(); return; }
  const pending = jobs.filter((entry) => !terminal.has(entry.state.status));
  if (!pending.length) return;
  polling = true;
  let nextApproval = null, saved = null, failed = null, historyChanged = false;
  try {
    const results = await Promise.allSettled(pending.map((entry) => api(`/api/jobs/${encodeURIComponent(entry.id)}`)));
    for (const [index, result] of results.entries()) {
      const entry = pending[index];
      if (result.status === "rejected") {
        if (entry === job) setPreviewStatus(`Connection lost. Retrying… ${result.reason.message}`);
        continue;
      }
      let state = result.value;
      if (typeof state.enhancedPrompt === "string" && state.enhancedPrompt.trim() && !entry.enhancementCaptured && entry.workspaceId) {
        entry.enhancementCaptured = true;
        workspaceState.set(storageKey("lastEnhancedPrompt", entry.workspaceId), state.enhancedPrompt, rememberPrompts);
        if (entry.workspaceId === workspace.id && settings) syncPromptReuse();
      }
      delete state.enhancedPrompt;
      if (entry.cancelRequested && ["missing", "discarded"].includes(state.status)) state = { status: "canceled" };
      if (state.status === "approval" && entry.state.status !== "approval" && !reviewPhase(entry)) nextApproval ??= entry;
      if (state.status === "failed" && !entry.cancelRequested) failed ??= entry;
      if (state.status === "saved") saved = entry;
      if (state.status === "saved" && entry.replaceOriginal) {
        entry.replaceOriginal(state.images?.[0]).catch((failure) =>
          error(`Output saved. Could not replace the original. ${failure.message}`, "#result-error"));
        delete entry.replaceOriginal;
      }
      if (state.savedImage) historyChanged = true;
      delete state.savedImage;
      completionSound.notify(entry, state);
      for (const key of ["generationStarted", "generationFinished"]) if (Number.isFinite(state[key])) entry[key] ??= state[key];
      entry.state = state;
      if (state.canContinueVideo) {
        if (state.clip) videoDirector.restoreClips([state.clip]);
        lastContinuableVideo = { id: entry.id, filename: state.images[0].filename };
        store("lastContinuableVideo", lastContinuableVideo, "video");
      }
      if (state.refmod && entry.refmodCreation) {
        const originId = queuedWorkspace(entry)?.id ?? (entry.panel === "pruna" ? legacyH3Workspace().id : entry.panel);
        const profile = profileSettings.get(originId) || read("settings", originId) || {};
        profile.refmodEnabled ??= Boolean(profile.refmod);
        profile.refmod = state.refmod;
        profile.refmodStrength = 1;
        store("settings", profile, originId);
        const refmods = bootstrap?.catalog?.refmods;
        if (refmods) {
          if (!refmods.includes(state.refmod)) refmods.push(state.refmod);
          if (workspace.id === originId) renderForm();
          else { renderRefmods(); syncRefmodControls(); }
        }
      }
      if (entry === job) {
        updateStatus(state);
        if (state.savedImageUnavailable) error("File saved. Could not record it in Recent saves.", "#result-error");
      }
    }
    if (failed) notifyDesktop(failed, "A job failed. Open the queue for details.");
    if (nextApproval && !nextApproval.cancelRequested) notifyDesktop(nextApproval, "A result is ready for review.");
    else if (!failed && saved && !saved.cancelRequested && !sequenceBuilder.hasNext(saved.id)
      && !jobs.some((entry) => !terminal.has(entry.state.status))) notifyDesktop(saved, "Queue finished.");
    if (historyChanged) {
      void refreshSavedImages();
      workspaceEvents.postMessage({ savedImagesChanged: true });
    }
    const keepPreview = reviewPhase(job) === "saving" || (job?.state.status === "saved" && transferablePreview());
    if (!keepPreview) {
      if (nextApproval && job?.state.status !== "approval") selectJob(nextApproval.id);
      else if (!job || !visibleQueueJob(job) || (terminal.has(job.state.status) && pending.includes(job))) {
        const next = jobs.find((entry) => ["running", "approval"].includes(entry.state.status))
          || jobs.find((entry) => !terminal.has(entry.state.status));
        if (next) selectJob(next.id);
      }
    }
    if (saved && job !== saved) {
      clearTimeout(queueSaveTimer);
      queueSaveTimer = setTimeout(() => {
        queueSaveTimer = undefined;
        if (!stopped) renderQueue();
      }, 3200);
    }
    renderQueue(); saveJobs(); syncButtons();
  } finally {
    polling = false;
    if (jobs.some((entry) => !terminal.has(entry.state.status))) schedulePoll();
  }
}

function queueJob(details) {
  const entry = { ...details, state: { status: "queued" } };
  if (!rememberPrompts) delete entry.settings;
  jobs.push(entry);
  if (!job || terminal.has(job.state.status)) selectJob(entry.id);
  renderQueue(); saveJobs(); schedulePoll(250);
}

function rememberSubmittedSeeds(origin, profile, submittedPost, values, result) {
  if (profileSettings.get(origin.id) !== profile && settings !== profile) return;
  let changed = false;
  const remember = (path, target, request, seed) => {
    if (!request?.randomSeed || !Number.isSafeInteger(seed) || target.seed !== request.seed) return;
    target.seed = seed;
    if (workspace === origin && settings === profile) setControl($(`[data-setting="${path}"]`), seed);
    changed = true;
  };
  if (values.panel === "post") {
    if (profile.post !== submittedPost) return;
    const { effects } = values.post;
    if (usesPostSeed(values.post)) remember("post.seed", profile.post, values.post, result.seed);
    if (effects.finish) remember("post.finish.seed", profile.post.finish, values.post.finish, result.finishSeed);
  } else {
    remember("seed", profile, values, result.seed);
    remember("lm.seed", profile.lm, values.lm, result.lmSeed);
    remember("finish.seed", profile.finish, values.finish, result.finishSeed);
  }
  if (changed) store("settings", profile, origin.id);
}

function clearQueueFeedback() {
  clearTimeout(queueFeedbackTimer);
  queueFeedbackTimer = undefined;
}

function videoEnhancement(enabled) {
  if (!enabled) return { enabled };
  return { enabled, ...videoEnhanceFields(settings),
    enhanceSystemPrompt: videoPresets().find((item) => item.id === settings.enhancePreset)?.text };
}

async function prepareVideo(values) {
  const { characterProfileId } = values;
  delete values.characterProfileId;
  const character = values.mode === "ref2va" && characterProfileId;
  if (character && !swapProfiles.ready()) throw new Error("Wait for the character library or choose the character again.");
  const identity = character && { characterProfileId, ...swapProfiles.identity() };
  const enhance = values[videoEnhanceSetting(values)] === true;
  if (enhance) values.enhanceSystemPrompt ??= videoEnhancement(true).enhanceSystemPrompt;
  const useVision = enhance && videoModelHasVision(values);
  Object.assign(values, await videoMedia.prepare(values, useVision));
  if (identity) {
    const { references } = await api("/api/video/character", identity, 180_000);
    values.references.unshift(...references);
    if (values.characterFirstFrame && identity.identityMode === "individual") values.source = references[0].name;
  }
}

async function generate(event) {
  event.preventDefault();
  if (isModelBlocked() || generateButton.disabled || !(panel === "post" ? postMedia.reportValidity() : $("#generation-form").reportValidity())) return;
  clearQueueFeedback();
  error(); starting = true; syncButtons();
  try {
    const origin = workspace, profile = settings, submittedPost = profile.post;
    const values = structuredClone(profile);
    const pinned = pinnedPrompts.get(origin.id);
    if (pinned && enhancementEnabled()) {
      values.prompt = pinned;
      if (panel === "video") values[videoEnhanceSetting(values)] = false;
      else values.reuseEnhancedPrompt = true;
    }
    const takes = origin.panel === "video" ? videoDirector.takes() : 1;
    values.panel = origin.panel;
    const autoApprove = autoApproveEnabled();
    if (values.panel === "edit") Object.assign(values, await editMedia.prepare(values));
    if (values.panel === "i2i") {
      if (characterTab.hidden) values.characterEnabled = false;
      Object.assign(values, await i2iMedia.prepare(values));
    }
    if (values.panel === "character") Object.assign(values, await characterMedia.prepare(values.photoRemixMP));
    if (values.panel === "character-swap") {
      Object.assign(values, swapProfiles.identity());
      const [source, references] = await Promise.all([swapMedia.prepare(), swapReferences.prepare()]);
      Object.assign(values, source, { references });
    }
    const replaceOriginal = values.panel === "post" && postMedia.replacement();
    if (autoApprove && !replaceOriginal) values.autoApprove = true;
    if (values.panel === "post") Object.assign(values, await postMedia.prepare(values));
    if (values.panel === "video-edit") Object.assign(values, await videoEdit.prepare(values));
    const continuation = continuationSource && {
      id: continuationSource.id, ...videoDirector.continuation(),
      enhance: videoEnhancement(values[videoEnhanceSetting(values)]),
    };
    if (continuation && !values.prompt.trim()) throw new Error("Describe what happens next.");
    if (values.panel === "video" && !continuation) await prepareVideo(values);
    if (values.panel === "qwen") Object.assign(values, await qwenMedia.prepare(values));
    if (values.panel === "pruna" && values.mode === "edit") {
      const [source, ...references] = await prunaMedia.prepare();
      Object.assign(values, { source, references });
    }
    if (rememberPrompts) {
      const label = values.panel === "post" ? `${postMedia.label(values)} · ${values.sourceLabel}`
        : values.prompt.trim() || values.sourceLabel || values.gridImage?.split("/").pop() || (values.panel === "character-swap" ? "Character Swap" : queueWorkflows[origin.task][0]);
      values.queueLabel = label.replace(/\s+/g, " ").slice(0, 100);
    }
    const label = values.queueLabel || "Video";
    let baseSeed;
    for (let i = 0; i < takes; i++) {
      if (takes > 1) values.queueLabel = `Take ${i + 1}/${takes} · ${label}`;
      if (i) { values.randomSeed = false; values.seed = baseSeed + i * 1000; }
      const result = continuation ? await api("/api/video/continue", {
        ...continuation, autoApprove, prompt: values.prompt.trim(), duration: values.duration, loras: values.loras,
        queueLabel: values.queueLabel && "Continue · " + values.queueLabel,
        seed: values.randomSeed ? null : values.seed, unloadTextEncoder: values.unloadTextEncoder, unloadH3: values.unloadH3,
      }) : await api("/api/generate", values, ["character-swap", "video-edit"].includes(values.panel) ? 180_000 : undefined);
      if (!i) {
        baseSeed = result.seed;
        rememberSubmittedSeeds(origin, profile, submittedPost, values, result);
      }
      if (replaceOriginal) result.replaceOriginal = replaceOriginal;
      queueJob(result);
    }
    if (origin === workspace && !shuttingDown) {
      queueFeedbackTimer = setTimeout(() => { queueFeedbackTimer = undefined; syncButtons(); }, 620);
    }
  } catch (failure) { error(failure.message); }
  finally { starting = false; syncButtons(); }
}

function selectedVideoSource() {
  if (panel !== "video" || !document.documentElement.hasAttribute("data-video-director")) return;
  const clip = videoDirector.clip(job?.id);
  if (clip || job?.state.canContinueVideo) return { id: job.id, filename: (clip?.image ?? job.state.images[0]).filename };
  return continuationSource || lastContinuableVideo;
}

function clearContinuation() {
  if (continuationSource) {
    pinnedPrompts.delete("video");
    settings = profileSettings.get("video");
    inspectorSelection.set("video", continuationSource.inspector);
  }
  continuationSource = undefined;
  continueVideo.checked = false;
  document.documentElement.removeAttribute("data-continuing");
}

function setContinuation(source) {
  pinnedPrompts.delete("video");
  clearQueueFeedback();
  if (source) {
    const clip = videoDirector.clip(source.id);
    const inspector = continuationSource?.inspector ?? inspectorSelection.get(workspace.id);
    if (!continuationSource) {
      settings = structuredClone(settings);
      settings.prompt = "";
      inspectorSelection.set(workspace.id, "settings");
    }
    continuationSource = { ...source, inspector };
    document.documentElement.setAttribute("data-continuing", "");
    videoDirector.configure(clip);
    if (clip?.loras) settings.loras = clip.loras.map(item => ({ ...item, strengthClip: null }));
  } else clearContinuation();
  error();
  renderForm();
  inspectorContent.scrollTop = 0;
}
continueVideo.onchange = () => setContinuation(continueVideo.checked ? selectedVideoSource() : null);
$("#continuation-context").onchange = () => videoMedia.refresh();
$("#video-view").addEventListener("change", () => { if (continuationSource) setContinuation(null); });

function syncRefmodForm() {
  $("#refmod-submit").disabled = creatingRefmod || !refmodMedia?.ready() || !$("#refmod-name").value.trim();
  $("#refmod-submit-label").textContent = creatingRefmod ? "Uploading…" : "Create RefMod";
  $("#refmod-close").disabled = $("#refmod-name").disabled = creatingRefmod;
  $("#refmod-photo-slots").inert = creatingRefmod;
}

const refmodDialog = $("#refmod-dialog");
$("#refmod-create").addEventListener("click", () => {
  $("#refmod-create-error").hidden = true;
  refmodDialog.dataset.workspaceId = workspace.id;
  refmodDialog.showModal();
  syncRefmodForm();
});
$("#refmod-name").addEventListener("input", syncRefmodForm);
refmodDialog.addEventListener("cancel", (event) => { if (creatingRefmod) event.preventDefault(); });
$("#refmod-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if ($("#refmod-submit").disabled) return;
  const name = $("#refmod-name").value.trim(), notice = $("#refmod-create-error");
  notice.hidden = true;
  creatingRefmod = true; syncRefmodForm();
  try {
    const images = await refmodMedia.prepare();
    queueJob(await api("/api/pruna/refmods", { name, images, workspaceId: refmodDialog.dataset.workspaceId }));
    refmodMedia.clear();
    $("#refmod-name").value = "";
    refmodDialog.close();
  } catch (failure) { notice.textContent = failure.message; notice.hidden = false; }
  finally { creatingRefmod = false; syncRefmodForm(); }
});

const deleteRefmodDialog = $("#delete-refmod-dialog");
const deleteRefmodConfirm = $("#confirm-delete-refmod");
const deleteRefmodCancel = deleteRefmodDialog.querySelector("[data-close]");
$("#refmod-delete").addEventListener("click", () => {
  deleteRefmodDialog.dataset.refmod = settings.refmod;
  const label = $("#pruna-refmod").selectedOptions[0].textContent;
  $("#delete-refmod-name").textContent = label;
  presetError("#delete-refmod-error");
  deleteRefmodDialog.showModal();
  deleteRefmodCancel.focus();
});
deleteRefmodDialog.addEventListener("cancel", (event) => { if (deleteRefmodConfirm.disabled) event.preventDefault(); });
$("#delete-refmod-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (deleteRefmodConfirm.disabled) return;
  const name = deleteRefmodDialog.dataset.refmod;
  deleteRefmodConfirm.disabled = deleteRefmodCancel.disabled = true;
  presetError("#delete-refmod-error");
  try {
    await api("/api/pruna/refmods/delete", { name });
    for (const id of ["pruna", "h3-generation", "h3-edit", "video"]) {
      const profile = profileSettings.get(id) || read("settings", id);
      if (profile?.refmod !== name) continue;
      profile.refmod = "";
      profile.refmodEnabled = false;
      store("settings", profile, id);
    }
    deleteRefmodDialog.close();
    if (bootstrap?.catalog?.refmods) {
      bootstrap.catalog.refmods = bootstrap.catalog.refmods.filter((refmod) => refmod !== name);
      renderRefmods(); syncRefmodControls(); saveSettings();
      $("#refmod-create").focus();
    }
  } catch (failure) { presetError("#delete-refmod-error", failure.message); }
  finally { deleteRefmodConfirm.disabled = deleteRefmodCancel.disabled = false; }
});

async function resolveReview(reviewedJob, requestId, decision) {
  reviewedJob.reviewDecision = decision;
  if (job === reviewedJob) updateStatus(reviewedJob.state);
  renderQueue();
  try { await api("/api/decision", { id: reviewedJob.id, requestId, decision }); }
  catch (failure) {
    delete reviewedJob.reviewDecision;
    if (job === reviewedJob) updateStatus(reviewedJob.state);
    renderQueue();
    throw failure;
  }
  if (!terminal.has(reviewedJob.state.status)) {
    reviewedJob.state = { status: "running", node: decision === "accept" ? "69" : "47" };
    if (job === reviewedJob) updateStatus(reviewedJob.state);
  }
  renderQueue(); saveJobs(); schedulePoll(200);
}

async function decide(decision) {
  if (!approval || deciding) return;
  const reviewedJob = job;
  const requestId = approval.request_id;
  deciding = true; syncButtons(); error("", "#result-error");
  try {
    await resolveReview(reviewedJob, requestId, decision);
  } catch (failure) { error(failure.message, "#result-error"); }
  finally { deciding = false; syncButtons(); }
}

function openVideoDraft() {
  inspectorSelection.set("video", "input");
  if (panel === "video" && bootstrap) { applyAnimationDraft(); renderForm(); }
  location.hash = "#video-generation";
}

async function animateImage() {
  const button = $("#animate");
  if (button.hidden || button.disabled) return;
  const reviewedJob = job, { request_id: requestId, animationPrompt, images: [preview] } = approval;
  deciding = true; animatingJob = reviewedJob; renderQueue(); syncButtons(); error("", "#result-error");
  try {
    const response = await fetch(preview.url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error("Could not copy the preview from ComfyUI. Try Animate again.");
    const blob = await response.blob();
    await videoMedia.transfer(new File([blob], preview.filename, { type: blob.type }), animationPrompt);
    try { await resolveReview(reviewedJob, requestId, "deny"); }
    catch (failure) {
      if (failure.status !== 409) throw new Error(`First frame copied. Could not close image approval. ${failure.message}`);
      schedulePoll(100);
    }
    openVideoDraft();
  } catch (failure) { error(failure.message, "#result-error"); }
  finally { animatingJob = null; deciding = false; renderQueue(); syncButtons(); }
}

async function sendPreview(destination) {
  const preview = transferablePreview();
  if (!preview || $("#send-preview").disabled || $(`#send-to-${destination}`).hidden) return;
  const sourceJob = job, sourceRoute = location.hash;
  const target = preferredWorkspace(destination);
  sendingPreview = true; error("", "#result-error"); syncButtons();
  try {
    const response = await fetch(preview.url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error("Could not copy the preview from ComfyUI.");
    const limit = (preview.media_type === "video" ? 256 : 40) * 1024 * 1024;
    if (Number(response.headers.get("Content-Length")) > limit) throw new Error("This preview exceeds the destination's upload limit.");
    const blob = await response.blob();
    if (blob.size > limit) throw new Error("This preview exceeds the destination's upload limit.");
    const file = new File([blob], preview.filename, { type: blob.type });

    if (destination === "post" && !(panel === "post" && settings) && !profileSettings.has("post")) {
      const { defaults } = await api("/api/bootstrap?panel=post");
      if (!defaults.post?.effects) throw new Error("Restart Arcshift to load the Post Processing suite.");
      if (!profileSettings.has("post")) profileSettings.set("post", restoreProfile(defaults, read("settings", "post")));
    }
    if (destination === "edit") await editMedia.transfer(file, { validateForKlein: target.panel === "edit" });
    else if (destination === "video") await videoMedia.transfer(file);
    else if (destination === "video-edit") await videoEdit.transfer(file);
    else await postMedia.transfer(file);
    if (job === sourceJob && location.hash === sourceRoute) {
      if (destination === "video") openVideoDraft();
      else if (workspace !== target) location.hash = target.hash;
      else if (destination === "edit") $(`:is(.edit-inputs, .pruna-edit-inputs)[data-panel-only="${target.panel}"]`).scrollTop = 0;
    }
  } catch (failure) {
    if (job === sourceJob) error(failure.message, "#result-error");
  } finally {
    sendingPreview = false; syncButtons();
  }
}

async function cancelJob(entry) {
  if (!entry || entry === animatingJob || terminal.has(entry.state.status) || entry.canceling || entry.cancelRequested) return;
  entry.canceling = true; renderQueue(); syncButtons(); error("", "#result-error");
  try {
    await api("/api/cancel", { id: entry.id });
    entry.cancelRequested = true;
    if (entry === job) {
      approval = null;
      setPreviewStatus("Canceling…");
    }
    saveJobs(); schedulePoll(100);
  } catch (failure) { error(failure.message, "#result-error"); }
  finally { entry.canceling = false; renderQueue(); syncButtons(); }
}

function updateElapsed() {
  const element = $("#elapsed"), start = job?.generationStarted;
  const end = job?.generationFinished ?? (job?.state.status === "running" ? Date.now() : undefined);
  element.hidden = !Number.isFinite(start) || !Number.isFinite(end);
  if (element.hidden) return;
  const ms = Math.max(0, end - start), seconds = Math.floor(ms / 1000), hours = Math.floor(seconds / 3600);
  const clock = `${Math.floor(seconds / 60) % 60}:${String(seconds % 60).padStart(2, "0")}`;
  element.textContent = ms < 1000 ? `${(ms / 1000).toFixed(1)} s` : hours ? `${hours}:${clock.padStart(5, "0")}` : clock;
  element.setAttribute("aria-label", `Generation time: ${element.textContent}`);
}

function applyAnimationDraft() {
  const draft = videoMedia.animationDraft();
  if (!draft || draft.id === settings.animationDraftId) return;
  Object.assign(settings, { animationDraftId: draft.id, mode: "i2va", prompt: draft.prompt ?? settings.prompt });
  store("settings", settings);
}

function showStartupCover(phase, message) {
  if (startupCover.hidden) return;
  startupCover.dataset.phase = phase;
  $("#startup-cover-message").textContent = message;
  startupCoverRetry.hidden = phase !== "error";
  if (!startupCoverRetry.hidden) startupCoverRetry.focus({ preventScroll: true });
}

function hideStartupCover() {
  startupCover.hidden = true;
  workspaceShell.inert = false;
}

async function revealStartupWorkspace() {
  startupCover.dataset.phase = "leaving";
  const fade = startupCover.getAnimations().find(({ transitionProperty }) => transitionProperty === "opacity");
  await fade?.finished.catch(() => {});
  hideStartupCover();
}

async function refresh(transition) {
  if (shuttingDown || stopped || retryStartupConnection) return;
  const booting = workflowGrid.hasAttribute("data-workspace-booting");
  if (booting) showStartupCover("loading", "Loading workspace…");
  const requestedWorkspace = workspace, requestedPanel = workspace.panel, version = ++bootstrapVersion;
  const current = () => requestedWorkspace === workspace && version === bootstrapVersion;
  error();
  const connection = $("#connection"); connection.disabled = true;
  connection.className = "connection checking"; $("#connection-label").textContent = "Connecting";
  try {
    const query = new URLSearchParams({ panel: requestedPanel });
    if (requestedWorkspace.mode) query.set("mode", requestedWorkspace.mode);
    if (["generation", "edit", "qwen", "i2i", "character"].includes(requestedPanel)) {
      const saved = settings || read("settings", requestedWorkspace.id);
      for (const name of ["textEncoder", "vae"]) {
        if (typeof saved?.[name] === "string" && saved[name]) query.set(name, saved[name]);
      }
    }
    const [data, presetFailure] = await Promise.all([
      api(`/api/bootstrap?${query}`),
      requestPresets().then(() => null, (failure) => failure),
      transition?.ready,
    ]);
    if (!current()) return;
    if (requestedPanel === "post" && !data.defaults.post?.effects) throw new Error("Restart Arcshift to load the Post Processing suite.");
    bootstrap = data;
    autoApprovalSupported = data.autoApproveImages === true;
    if (!settings) {
      settings = profileSettings.get(requestedWorkspace.id) || restoreWorkspace(requestedWorkspace, bootstrap.defaults, inheritedPrompt);
      profileSettings.set(requestedWorkspace.id, settings);
      inheritedPrompt = undefined;
    }
    connection.className = `connection${bootstrap.catalog ? "" : " offline"}`;
    $("#connection-label").textContent = bootstrap.catalog ? "ComfyUI connected" : "Reconnect";
    connection.title = `${bootstrap.comfyUrl} · Refresh connection and models`;
    $("#connection-notice").hidden = !bootstrap.connectionError;
    $("#connection-details").textContent = bootstrap.connectionError || "";
    if (!bootstrap.connectionError) $("#connection-notice").open = false;
    useAvailableModelChoices();
    if (requestedPanel === "video") {
      await videoMedia.load();
      if (!current()) return;
      applyAnimationDraft();
    }
    if (requestedWorkspace.task === "edit") {
      const media = { edit: editMedia, pruna: prunaMedia, qwen: qwenMedia }[requestedPanel];
      await media.load();
      if (!current()) return;
    }
    if (requestedPanel === "character") {
      await Promise.all([characterMedia.load(), characterProfiles.load(settings, data.catalog?.loras || [], data.catalog?.loraChoices)]);
      if (!current()) return;
    }
    if (requestedPanel === "character-swap") {
      await Promise.all([swapMedia.load(), swapReferences.load(), swapProfiles.load(settings)]);
      if (!current()) return;
    }
    if (requestedPanel === "video-edit") {
      await videoEdit.load(settings);
      if (!current()) return;
      await swapProfiles.load(settings);
      if (!current()) return;
    }
    renderForm();
    if (booting || requestedPanel === "video") void sequenceBuilder.refresh();
    if (presetFailure) error("Could not load user presets. " + presetFailure.message);
    if (requestedPanel === "i2i") await i2iMedia.load();
    if (requestedPanel === "post") await postMedia.load();
    if (booting && current()) {
      if (job && !startupPoll) {
        selectJob(job.id);
        startupPoll = poll();
      }
      await startupPoll;
    }
  } catch (failure) {
    if (!current()) return;
    connection.className = "connection offline"; $("#connection-label").textContent = "Reconnect";
    error("Could not load Arcshift. " + failure.message);
  } finally {
    if (current()) {
      connection.disabled = false; $("#generation-form").inert = !settings;
      editInputs.inert = !settings || panel !== "edit";
      for (const section of $$(".pruna-edit-inputs")) section.inert = !settings || section.hidden;
      $("#character-composition").inert = !settings || panel !== "character";
      $("#swap-composition").inert = !settings || panel !== "character-swap";
      postMediaType.inert = !settings || panel !== "post";
      $("#prompt").disabled = !settings || panel === "post" || panel === "video-edit";
      videoTemplates.sync();
      renderModelCover();
      if (booting) {
        renderSavedImages();
        renderQueue(); saveJobs();
        workflowGrid.removeAttribute("data-workspace-booting");
        workflowGrid.removeAttribute("aria-busy");
        workflowGrid.inert = false;
        if (startupCover.hidden) {
          for (const column of workflowGrid.children) animateTabContent(column, { opacity: 0 }, 220);
        } else await revealStartupWorkspace();
      }
      finishWorkspaceTransition(transition);
    }
  }
}

async function applyPreferences(changes, share = false) {
  if (share) workspaceEvents.postMessage({ preferences: changes });
  if (changes.startupWorkspace) startupWorkspace = changes.startupWorkspace;
  if (changes.visibleWorkspaces) {
    const hideCurrent = visibleWorkspaces.includes(workspace.task) && !changes.visibleWorkspaces.includes(workspace.task);
    visibleWorkspaces = changes.visibleWorkspaces;
    if (hideCurrent && share) location.hash = workspaceForRoute("").hash;
    selectWorkflowTab();
  }
  if (typeof changes.generateShortcut === "boolean") setGenerateShortcut(changes.generateShortcut);
  if (typeof changes.normalizeLoraNames === "boolean") setNormalizeLoraNames(changes.normalizeLoraNames);
  if (typeof changes.desktopNotifications === "boolean") desktopNotifications = changes.desktopNotifications;
  if (typeof changes.reduceAnimations === "boolean") {
    document.documentElement.toggleAttribute("data-reduce-animations", changes.reduceAnimations);
    stopMotionIfNeeded();
  }
  const revealHistory = simplifyQueue && changes.simplifyQueue === false;
  const trimHistory = changes.recentSavesLimit < savedImages.length;
  if (trimHistory) {
    savedImagesVersion++;
    savedImages = savedImages.slice(0, changes.recentSavesLimit);
  }
  if (trimHistory || typeof changes.simplifyQueue === "boolean") {
    simplifyQueue = changes.simplifyQueue ?? simplifyQueue;
    renderSavedImages();
  }
  if (revealHistory) void refreshSavedImages();
  if (typeof changes.soundEnabled === "boolean") {
    soundToggle.checked = changes.soundEnabled;
    workspaceState.set(storageKey("soundEnabled"), soundToggle.checked, share);
    completionSound.unlock();
  }
  await setDraftPreferences(changes, share);
  if (share) await workspaceState.flush();
}

async function applyStartupSettings(info) {
  const version = $("#app-version");
  if (typeof info.appVersion === "string" && info.appVersion) {
    version.textContent = info.appVersion;
    version.hidden = false;
  }
  await applyPreferences(info);
  if (!location.hash) {
    workspace = workspaceForRoute();
    panel = workspace.panel;
    loraPresetName = workspaceLoraPreset();
    characterPresetName = read("characterPreset") || "";
  }
  if (!info.needsSetup && !info.onboarding) rememberWorkspace(workspace);
  selectWorkflowTab();
  renderWorkspaceHeader();
}

let reopenSetup;
async function setupFirstRun() {
  const linkedWorkspace = location.hash ? workspace.id : null;
  const check = () => api("/api/setup", undefined, 3500).catch(() => null);
  const initial = await check();
  if (initial) await applyStartupSettings(initial);
  const appearance = window.arcshiftTheme;
  const restoreSetupPreferences = (preferences = {}) => {
    for (const { id } of WORKSPACES) {
      if (preferences[id] && !read("settings", id)) store("settings", preferences[id], id);
    }
  };
  if (initial?.theme) appearance?.save(initial.theme);
  const dialog = $("#setup-dialog"), status = $("#setup-status-label"), path = $("#setup-path");
  const search = $("#setup-search"), connect = $("#setup-connect"), installations = $("#setup-installations");
  const connectLabel = $("#setup-connect-label");
  const folderHint = "Use the folder that contains the ComfyUI launcher.";
  let attempt = 0;
  let searching = false, launching = false;
  const hardwareStatus = $("#setup-hardware-status"), specs = $("#setup-specs");
  const hardwareContinue = $("#setup-hardware-continue"), hardwareRetry = $("#setup-hardware-retry");
  const loraGlobal = $("#setup-lora-global"), loraCustom = $("#setup-lora-custom");
  const loraBack = $("#setup-loras-back"), loraContinue = $("#setup-loras-continue"), loraStatus = $("#setup-loras-status");
  const loraOptions = $("#setup-lora-options");
  const loraSuggestions = $("#setup-lora-suggestions");
  const storageForm = $("#setup-storage-form"), storageStatus = $("#setup-storage-status");
  const storageBack = $("#setup-storage-back"), storageContinue = $("#setup-storage-continue");
  const storageWorkflow = $("#setup-storage-workflow"), storageGallery = $("#setup-storage-gallery-folder");
  const storageFields = $$(".setup-storage-fields input");
  const storageOpen = $$(".setup-storage-open");
  let storageTabs = {};
  const themeForm = $("#setup-theme-form"), themeOptions = $("#setup-theme-options");
  const themeStatus = $("#setup-theme-status"), themeBack = $("#setup-theme-back");
  const selectedTheme = () => themeForm.elements.theme.value;
  if (appearance) themeForm.elements.theme.value = appearance.current;
  const steps = $$("[data-setup-step]");
  const panels = $$(".setup-panel");
  const setupSize = new ResizeObserver(([{ borderBoxSize: [layout] }]) => {
    const { borderTopWidth, borderBottomWidth } = getComputedStyle(dialog);
    dialog.style.height = `${layout.blockSize + parseFloat(borderTopWidth) + parseFloat(borderBottomWidth)}px`;
  });
  dialog.addEventListener("close", () => {
    setupSize.disconnect();
    dialog.style.height = "";
    appearance?.preview(appearance.current);
  });
  const closeSetup = $("#setup-close");
  const goalFields = $$("#setup-goal-options input");
  const goalNext = $("#setup-goals-continue");
  const postOnly = () => plan.goals.length === 1 && plan.goals[0] === "post";
  const summaryOpen = $("#setup-summary-open");
  const summaryStatus = $("#setup-summary-status");
  let revisiting = false, reviewing = false;
  let plan = read("setupPlan", "generation") || {};
  let selectedWorkspace = linkedWorkspace;
  let hardware, modelSetup, loadingFolderSuggestions = false;
  let loraEdited = false, storageEdited = false, storageLoaded = false, loadingStorage = false;

  function showStep(step) {
    const sectionId = `setup-${step}`;
    const from = steps.findIndex((item) => item.dataset.setupStep === dialog.dataset.step);
    const to = steps.findIndex((item) => item.dataset.setupStep === step);
    dialog.dataset.step = step;
    closeSetup.hidden = !revisiting;
    for (const section of panels) section.hidden = section.id !== sectionId;
    for (const item of steps) {
      if (item.dataset.setupStep === step) item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
    }
    if (!dialog.open) {
      hideStartupCover();
      dialog.showModal();
      setupSize.observe(dialog.querySelector(".setup-layout"));
    }
    if (from !== to) {
      dialog.scrollTop = 0;
      if (!skipMotion() && glassCueMotion.matches) {
        animateTabContent($(`#${sectionId}`), { opacity: 0, translate: `${to > from ? 20 : -20}px 0` }, 380);
      }
    }
    if (step === "connection") return;
    dialog.setAttribute("aria-describedby", `${sectionId}-description`);
    $(`#${sectionId}-title`).focus({ preventScroll: true });
  }

  async function checkHardware() {
    showStep("hardware");
    hardwareContinue.disabled = true;
    hardwareRetry.hidden = true;
    specs.setAttribute("aria-busy", "true");
    hardwareStatus.dataset.tone = "working";
    hardwareStatus.textContent = "Reading this system…";
    try {
      hardware ??= await api("/api/setup/hardware");
      const gib = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
      for (const field of $$("[data-setup-spec]")) {
        const key = field.dataset.setupSpec;
        const value = hardware.hardware[key];
        field.textContent = typeof value === "number" ? `${gib.format(value / 1024 ** 3)} GiB${key === "vram" ? " VRAM" : ""}`
          : value || "Not detected";
      }
      hardwareStatus.dataset.tone = "success";
      hardwareStatus.textContent = hardware.simulated ? "Example hardware for this preview." : "System check complete.";
      hardwareContinue.disabled = false;
    } catch (failure) {
      hardware = null;
      hardwareStatus.dataset.tone = "error";
      hardwareStatus.textContent = failure.message;
      hardwareRetry.hidden = false;
      hardwareContinue.disabled = false;
    } finally { specs.setAttribute("aria-busy", "false"); }
  }

  async function openWorkspace(result = {}, destination = workspace) {
    const { preferences, theme } = result;
    restoreSetupPreferences(preferences);
    if (theme) appearance?.save(theme);
    retryStartupConnection = null;
    if (destination !== workspace) {
      history.replaceState(history.state, "", destination.hash);
      await switchPanel();
    } else {
      rememberWorkspace(workspace);
      await refresh();
    }
    store("setupPlan", null, "generation");
    dialog.close();
    resumeAfterRestart(result);
  }

  function showStorageExample() {
    const tab = storageWorkflow.value;
    const folder = $("#setup-storage-output-folder").value.trim().replaceAll("\\", "/").replace(/\/+$/, "");
    const prefix = $("#setup-storage-prefix").value.trim() || { video: "VideoGeneration", "video-edit": "VideoEdit", post: "PostProcessing" }[tab] || "Image";
    const filename = `${prefix}_00001.${tab.startsWith("video") ? "mp4" : "png"}`;
    $("#setup-storage-example").value = ["output", folder, filename].filter(Boolean).join("/");
  }

  function showStorageTab() {
    const tab = storageWorkflow.value;
    $("#setup-storage-input-field").hidden = tab === "generation";
    for (const field of storageFields) field.value = storageTabs[tab]?.[field.name] ?? "";
    showStorageExample();
  }

  async function showStorage() {
    showStep("storage");
    storageBack.querySelector("[data-label]").textContent = postOnly() ? "Optional features" : "LoRA folders";
    if (storageLoaded || loadingStorage) return;
    storageWorkflow.value = plan.goals[0];
    loadingStorage = true;
    try {
      const { input, output, inputFolders = [], outputFolders = [], galleryDefault, storage, loraFolders } = await api("/api/setup/storage", undefined, 6000);
      const roots = { input, output };
      const suggestions = { input: inputFolders, output: outputFolders };
      for (const button of storageOpen) {
        const type = button.dataset.storageRoot, path = roots[type];
        const label = $(`#setup-storage-${type}`);
        label.textContent = path || "Managed by ComfyUI";
        label.title = path || "";
        button.disabled = !path;
        $(`#setup-storage-${type}-suggestions`).replaceChildren(...suggestions[type].map((folder) => new Option(folder, folder)));
      }
      if (galleryDefault) storageGallery.placeholder = `${galleryDefault} (current library)`;
      if (!storageEdited) {
        Object.assign(storageTabs, storage?.tabs);
        storageGallery.value = storage?.galleryFolder || "";
        showStorageTab();
      }
      restoreLoraFolders(loraFolders);
      storageLoaded = true;
    } catch { /* Leave ComfyUI defaults available when the resolved folders are unavailable. */ }
    finally { loadingStorage = false; }
  }

  function showTheme() {
    appearance?.preview(selectedTheme());
    showStep("theme");
  }

  function loraFolderLabel(folder) {
    if (typeof folder !== "string" || !folder) return "";
    return folder.replaceAll("\\", "/").replace(/\/+(?:\*)?$/, "") + "/";
  }

  function restoreLoraFolders(settings) {
    if (!settings || loraEdited) return;
    loraGlobal.checked = settings.global !== false;
    loraCustom.hidden = loraGlobal.checked;
    for (const field of $$("[data-lora-folder]")) field.value = loraFolderLabel(settings.folders?.[field.dataset.loraFolder]);
  }

  function showLoraFolders() {
    showStep("loras");
    if (!loraCustom.hidden) void loadLoraFolderSuggestions();
  }

  function showSetupStep(result) {
    const { stage } = result;
    if (["loras", "storage", "theme"].includes(stage)) {
      if (plan.step === "goals") return showGoals();
      if (plan.step === "models") return showModels();
      if (plan.step === "optional") return showOptional();
    }
    if (["models", "edit", "video"].includes(stage)) return plan.step === "models" || stage !== "models" ? showModels() : showGoals();
    if (stage === "hardware") return checkHardware();
    if (stage === "loras") return showLoraFolders();
    if (stage === "storage") return showStorage();
    if (stage === "theme") return showTheme();
    if (stage === "complete") return openWorkspace(result);
    throw new Error("Could not resume setup. Reopen Arcshift and try again.");
  }

  async function resumeSetup(result) {
    if (!initial) await applyStartupSettings(result);
    else await applyPreferences(result);
    initGoals(plan.goals || result.goals, result.onboarding);
    restoreLoraFolders(result.loraFolders);
    if (result.theme) {
      appearance?.save(result.theme);
      themeForm.elements.theme.value = result.theme;
    }
    return showSetupStep({ ...result, stage: result.onboarding || "complete" });
  }

  function initGoals(goals, stage) {
    const fallback = stage === "edit" ? "edit" : stage === "video" ? "video"
      : workspace.task === "i2i" ? "generation" : workspace.task;
    const valid = Array.isArray(goals) && goalFields.some((input) => goals.includes(input.value));
    for (const input of goalFields) input.checked = valid ? goals.includes(input.value) : input.value === fallback;
    syncGoals();
  }

  function syncGoals() {
    plan.goals = goalFields.filter((input) => input.checked).map((input) => input.value);
    goalNext.disabled = !plan.goals.length;
    const video = plan.goals.some((goal) => goal.startsWith("video"));
    const vram = hardware?.hardware?.vram;
    const disk = hardware?.hardware?.disk;
    const space = disk == null ? "" : Math.floor(disk / 1024 ** 3) + " GiB free. ";
    $("[data-setup-step=loras]").hidden = postOnly();
    $("#setup-goals-status").textContent = !plan.goals.length ? "Select at least one activity."
      : postOnly() ? "No generation model is required. Check the nodes for the effects you want."
      : video && vram && vram <= 16 * 1024 ** 3 ? space + "Start with short clips at 480p to reduce video memory use."
      : space + "You’ll see the download size before installing anything.";
  }

  function savePlan(changes) {
    Object.assign(plan, changes);
    if (!revisiting) store("setupPlan", plan, "generation");
  }

  function showGoals() {
    syncGoals();
    savePlan({ step: "goals" });
    showStep("goals");
  }

  async function picker() {
    if (!modelSetup) {
      const { createModelSetup } = await import("./onboarding-models.js");
      modelSetup = createModelSetup({
        api, restart: () => restartWhenIdle(revisiting ? plan : null),
        saveSelection: (selections) => savePlan({ selections: { ...plan.selections, ...selections } }),
        onAdvance: async (payload) => {
          if (revisiting) plan.completed = payload;
          else await api("/api/setup/finish", payload, 30_000);
          await showOptional();
        },
      });
    }
    return modelSetup;
  }

  async function showModels() {
    savePlan({ step: "models" });
    showStep("models");
    try {
      const setup = await picker();
      hardware ??= await api("/api/setup/hardware").catch(() => null);
      await setup.open(plan.goals, hardware?.hardware, plan.selections, selectedWorkspace);
    } catch (failure) {
      const notice = $("#setup-models-status");
      notice.hidden = false;
      notice.dataset.tone = "error";
      notice.textContent = failure.message;
    }
  }

  async function showOptional() {
    savePlan({ step: "optional" });
    showStep("optional");
    try {
      await (await picker()).optional(plan.goals, hardware?.hardware, plan.selections);
    } catch (failure) {
      $("#setup-optional-status").textContent = failure.message;
    }
  }

  async function showSummary() {
    showStep("summary");
    summaryStatus.dataset.tone = "working";
    summaryStatus.textContent = "Checking your workspaces…";
    const review = $("#setup-summary-review"), back = $("#setup-summary-back");
    summaryOpen.disabled = review.disabled = back.disabled = true;
    $("#setup-results").replaceChildren();
    try {
      const linkedGoal = !revisiting && linkedWorkspace ? (workspace.task === "i2i" ? "generation" : workspace.task) : null;
      summaryStatus.textContent = await (await picker()).summary(plan.goals, plan.selections, selectedWorkspace, linkedGoal);
      summaryStatus.dataset.tone = "";
    } catch (failure) {
      summaryStatus.textContent = "Could not verify workspaces. " + failure.message;
      summaryStatus.dataset.tone = "error";
    } finally { summaryOpen.disabled = review.disabled = back.disabled = false; }
  }

  hardwareRetry.addEventListener("click", checkHardware);
  hardwareContinue.addEventListener("click", async () => {
    hardwareContinue.disabled = true;
    try {
      if (!revisiting) await api("/api/setup/hardware", {});
      showGoals();
    } catch (failure) {
      hardwareStatus.dataset.tone = "error";
      hardwareStatus.textContent = failure.message;
      hardwareContinue.disabled = false;
    }
  });
  $("#setup-goal-options").addEventListener("change", () => { syncGoals(); savePlan({}); });
  $("#setup-goals-back").addEventListener("click", checkHardware);
  goalNext.addEventListener("click", showModels);
  $("#setup-models-back").addEventListener("click", showGoals);
  $("#setup-optional-back").addEventListener("click", showModels);
  $("#setup-optional-continue").addEventListener("click", () => {
    if (reviewing) return showSummary();
    savePlan({ step: postOnly() ? "storage" : "loras" });
    if (postOnly()) return showStorage();
    showLoraFolders();
  });
  $("#setup-summary-review").addEventListener("click", () => {
    reviewing = true;
    if (!revisiting && linkedWorkspace && selectedWorkspace === linkedWorkspace) {
      const task = workspace.task === "i2i" ? "generation" : workspace.task;
      goalFields.find((input) => input.value === task).checked = true;
      syncGoals();
    }
    void showModels();
  });
  $("#setup-summary-back").addEventListener("click", () => {
    reviewing = false;
    showTheme();
  });
  $("#setup-results").addEventListener("change", ({ target }) => { selectedWorkspace = target.value; });

  function resumeAfterRestart(info) {
    const { setupRestart, ...state } = history.state || {};
    if (!setupRestart) return;
    history.replaceState(state, "");
    reopenSetup(info, setupRestart);
  }

  reopenSetup = (info, draft) => {
    revisiting = true;
    reviewing = false;
    selectedWorkspace = null;
    plan = draft || {};
    hardware = null;
    const storage = plan.storage || info.storage;
    storageTabs = structuredClone(storage?.tabs || {});
    storageGallery.value = storage?.galleryFolder || "";
    storageLoaded = storageEdited = loraEdited = false;
    storageWorkflow.selectedIndex = 0;
    showStorageTab();
    for (const status of [loraStatus, storageStatus, themeStatus, $("#setup-lm-status")]) status.hidden = true;
    themeForm.elements.theme.value = appearance.current;
    restoreLoraFolders(plan.loraFolders || info.loraFolders || { global: true });
    storageEdited = !!plan.storage;
    loraEdited = !!plan.loraFolders;
    initGoals(plan.goals || info.goals);
    if (draft) return plan.step === "optional" ? showOptional() : showModels();
    void checkHardware();
  };

  async function loadLoraFolderSuggestions() {
    if (loadingFolderSuggestions) return;
    loadingFolderSuggestions = true;
    try {
      const { folders } = await api("/api/setup/lora-folders", undefined, 6000);
      // Older backends can include nested folders in their suggestions.
      const parents = new Map();
      for (const folder of folders) {
        const parent = folder.split(/[\\/]/, 1)[0];
        if (parent && !parents.has(parent.toLowerCase())) parents.set(parent.toLowerCase(), parent);
      }
      loraSuggestions.replaceChildren(...Array.from(parents.values(), (parent) => new Option(parent + "/", parent + "/")));
    } catch {
      if (!loraCustom.hidden && loraStatus.hidden) {
        loraStatus.dataset.tone = "";
        loraStatus.textContent = "Folder suggestions are unavailable. You can enter a path.";
        loraStatus.hidden = false;
      }
    } finally { loadingFolderSuggestions = false; }
  }

  loraOptions.addEventListener("input", () => { loraEdited = true; });
  loraGlobal.addEventListener("change", () => {
    loraStatus.hidden = true;
    loraCustom.hidden = loraGlobal.checked;
    if (loraCustom.hidden) return;
    animateTabContent(loraCustom, { opacity: 0, translate: "0 6px" }, 240);
    void loadLoraFolderSuggestions();
  });
  loraBack.addEventListener("click", showOptional);
  $("#setup-loras-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (loraContinue.disabled) return;
    const global = loraGlobal.checked;
    const fields = $$("#setup-loras [data-lora-folder]");
    // Keep previously typed wildcard scopes compatible with older backends.
    const folders = global ? {} : Object.fromEntries(fields.map((field) => [
      field.dataset.loraFolder, field.value.trim().replace(/([^\\/ .])[\\/]\*$/, "$1"),
    ]));
    if (revisiting) {
      if (loraEdited) plan.loraFolders = { global, folders };
      return showStorage();
    }
    loraEdited = true;
    loraBack.disabled = loraContinue.disabled = loraOptions.disabled = true;
    loraStatus.dataset.tone = "working";
    loraStatus.textContent = "Saving LoRA preferences…";
    loraStatus.hidden = false;
    try {
      await api("/api/setup/finish", { stage: "loras", loraFolders: { global, folders } });
      loraStatus.hidden = true;
      await showStorage();
    } catch (failure) {
      loraStatus.dataset.tone = "error";
      loraStatus.textContent = failure.message;
    } finally { loraBack.disabled = loraContinue.disabled = loraOptions.disabled = false; }
  });

  storageWorkflow.addEventListener("change", showStorageTab);
  storageGallery.addEventListener("input", () => { storageEdited = true; });
  for (const field of storageFields) field.addEventListener("input", () => {
    storageEdited = true;
    const tab = storageWorkflow.value;
    const entries = storageFields.filter((item) => !item.closest("label").hidden && item.value.trim())
      .map((item) => [item.name, item.value.trim()]);
    if (entries.length) storageTabs[tab] = Object.fromEntries(entries);
    else delete storageTabs[tab];
    showStorageExample();
  });
  for (const button of storageOpen) button.addEventListener("click", async () => {
    button.disabled = true;
    storageStatus.hidden = true;
    try {
      const { simulated } = await api("/api/setup/storage/open-folder", { type: button.dataset.storageRoot });
      if (simulated) {
        storageStatus.dataset.tone = "";
        storageStatus.textContent = "Folder opening is simulated in this preview.";
        storageStatus.hidden = false;
      }
    } catch (failure) {
      storageStatus.dataset.tone = "error";
      storageStatus.textContent = failure.message;
      storageStatus.hidden = false;
    } finally { button.disabled = false; }
  });
  storageBack.addEventListener("click", () => postOnly() ? showOptional() : showLoraFolders());
  storageForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (storageContinue.disabled) return;
    const storage = { tabs: storageTabs, galleryFolder: storageGallery.value.trim() };
    if (revisiting) {
      if (storageEdited) plan.storage = storage;
      return showTheme();
    }
    storageBack.disabled = storageContinue.disabled = true;
    storageStatus.dataset.tone = "working";
    storageStatus.textContent = "Saving storage preferences…";
    storageStatus.hidden = false;
    try {
      await api("/api/setup/finish", { stage: "storage", storage });
      storageStatus.hidden = true;
      showTheme();
    } catch (failure) {
      storageStatus.dataset.tone = "error";
      storageStatus.textContent = failure.message;
    } finally { storageBack.disabled = storageContinue.disabled = false; }
  });

  themeOptions.addEventListener("change", () => {
    themeStatus.hidden = true;
    appearance?.preview(selectedTheme());
  });
  themeBack.addEventListener("click", () => {
    appearance?.preview(appearance.current);
    void showStorage();
  });
  themeForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void showSummary();
  });
  summaryOpen.addEventListener("click", async () => {
    if (summaryOpen.disabled) return;
    const theme = selectedTheme();
    const selected = $("#setup-results input:checked")?.value;
    const destination = WORKSPACES.find((item) => item.id === selected) || workspace;
    summaryOpen.disabled = closeSetup.disabled = true;
    $("#setup-summary").inert = true;
    summaryStatus.dataset.tone = "working";
    summaryStatus.textContent = "Opening workspace…";
    try {
      const payload = revisiting
        ? { ...plan.completed, theme, loraFolders: plan.loraFolders, storage: plan.storage }
        : { stage: "theme", theme };
      const result = await api("/api/setup/finish", payload, 30_000);
      if (result.stage === "complete") await openWorkspace(result, destination);
      else await showSetupStep(result);
    } catch (failure) {
      summaryStatus.dataset.tone = "error";
      summaryStatus.textContent = failure.message;
    } finally {
      summaryOpen.disabled = closeSetup.disabled = false;
      $("#setup-summary").inert = false;
    }
  });

  function message(phase, text) {
    dialog.dataset.phase = phase;
    status.textContent = text;
  }
  function syncControls() {
    search.disabled = searching || launching;
    connect.disabled = launching || !path.value.trim();
    path.disabled = installations.disabled = launching;
    connectLabel.textContent = launching ? "Starting…" : "Save and start";
  }
  function showConnectionSetup(info) {
    path.value = info?.installation || "";
    syncControls();
    showStep("connection");
    void find();
  }

  function startConfiguredConnection() {
    if (shuttingDown || stopped) return;
    retryStartupConnection = startConfiguredConnection;
    showStartupCover("connecting", "Starting ComfyUI…");
    void waitForConnection(++attempt);
  }

  async function find(replacePath = false) {
    const current = attempt, originalPath = path.value;
    searching = true;
    syncControls();
    message("searching", "Looking for ComfyUI…");
    try {
      const { installations: folders } = await api("/api/setup/installations", undefined, 8000);
      if (current !== attempt) return;
      $("#setup-installations-field").hidden = folders.length < 2;
      installations.replaceChildren(new Option("Choose a folder", ""), ...folders.map((folder) => new Option(folder, folder)));
      if (folders.length === 1 && path.value === originalPath && (replacePath || !originalPath)) path.value = folders[0];
      if (folders.includes(path.value)) {
        installations.value = path.value;
        message("found", "ComfyUI installation found.");
      } else {
        message("idle", folders.length === 0 ? "No installation found. Enter the ComfyUI folder manually."
          : folders.length > 1 ? "Choose an installation or enter its folder." : folderHint);
      }
    } catch (failure) {
      if (current === attempt) message("error", failure.message);
    } finally {
      if (current === attempt) {
        searching = false;
        syncControls();
      }
    }
  }
  async function waitForConnection(current) {
    const deadline = Date.now() + 180_000;
    while (!shuttingDown && !stopped && current === attempt && Date.now() < deadline) {
      const result = await check();
      if (shuttingDown || stopped || current !== attempt) return;
      if (result?.connected && result.needsSetup === false) {
        attempt++;
        if (dialog.open) {
          launching = true;
          syncControls();
          connectLabel.textContent = "ComfyUI ready";
          message("ready", "ComfyUI connected.");
        }
        await resumeSetup(result);
        return;
      }
      if (retryStartupConnection && result?.needsSetup === true) {
        retryStartupConnection = null;
        showConnectionSetup(result);
        return;
      }
      if (result?.launchError) {
        if (retryStartupConnection) showStartupCover("error", result.launchError);
        else {
          launching = false;
          syncControls();
          message("error", result.launchError);
        }
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    if (!shuttingDown && !stopped && current === attempt) {
      if (retryStartupConnection) showStartupCover("error", "ComfyUI did not respond. Check its startup console and retry the connection.");
      else {
        launching = false;
        syncControls();
        message("error", "ComfyUI did not respond. Check the folder and try again.");
      }
    }
  }

  function dismissSetup() {
    if (revisiting && !closeSetup.disabled && !modelSetup?.busy && !loraContinue.disabled && !storageContinue.disabled) dialog.close();
  }
  closeSetup.addEventListener("click", dismissSetup);
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); dismissSetup(); });
  if (initial && typeof initial.needsSetup !== "boolean") {
    path.disabled = search.disabled = connect.disabled = true;
    message("error", "Reopen Arcshift with the launcher to load the updated setup.");
    showStep("connection");
    return false;
  }
  search.addEventListener("click", () => find(true));
  path.addEventListener("input", () => {
    if (path.value !== installations.value) installations.value = "";
    if (["error", "found"].includes(dialog.dataset.phase)) message("idle", folderHint);
    syncControls();
  });
  installations.addEventListener("change", () => {
    if (!installations.value) return;
    path.value = installations.value;
    message("found", "ComfyUI installation found.");
    syncControls();
  });
  $("#setup-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const directory = path.value.trim();
    if (!directory || launching) return;
    const current = ++attempt;
    searching = false;
    launching = true;
    syncControls();
    message("starting", "Starting ComfyUI…");
    try {
      const { installation } = await api("/api/setup", { directory });
      path.value = installation;
      await waitForConnection(current);
    } catch (failure) {
      launching = false;
      syncControls();
      message("error", failure.message);
    }
  });

  if (initial?.connected && initial.needsSetup === false && !initial.onboarding) {
    restoreSetupPreferences(initial.preferences);
    resumeAfterRestart(initial);
    return true;
  }
  if (initial?.connected && initial.needsSetup === false) {
    void resumeSetup(initial);
  } else if (!initial || initial.needsSetup === false) startConfiguredConnection();
  else showConnectionSetup(initial);
  return false;
}

async function switchPanel() {
  if (shuttingDown || stopped) return;
  const next = workspaceForRoute();
  rememberWorkspace(next);
  if (next === workspace) return;
  clearQueueFeedback();
  bootstrapVersion++;
  const transition = workflowGrid.hasAttribute("data-workspace-booting") ? undefined : beginWorkspaceTransition();
  const visibleInspector = inspectorPanels.find((section) => !section.hidden);
  if (visibleInspector) cancelTabAnimation(visibleInspector);
  if (panel === "post") postMedia.pauseSource();
  if (panel === "video-edit") videoEdit.close();
  if (panel === "character") characterProfiles.close();
  if (["character-swap", "video", "video-edit"].includes(panel)) swapProfiles.close();
  for (const id of ["#save-preset-dialog", "#delete-preset-dialog", "#enhance-preset-dialog", "#delete-enhance-preset-dialog"]) if ($(id).open) $(id).close();
  clearContinuation();
  if (settings) profileSettings.set(workspace.id, settings);
  inheritedPrompt = next.task === workspace.task ? settings?.prompt ?? inheritedPrompt : undefined;
  workspace = next; panel = next.panel; bootstrap = null; settings = profileSettings.get(next.id) || null;
  renderModelCover();
  selectWorkflowTab();
  renderWorkspaceHeader(true);
  loraPresetName = workspaceLoraPreset();
  characterPresetName = read("characterPreset") || "";
  $("#generation-form").inert = true; $("#prompt").disabled = true; editInputs.inert = true; postMediaType.inert = true;
  videoTemplates.sync();
  for (const section of $$(".pruna-edit-inputs")) section.inert = true;
  $("#character-composition").inert = true;
  $("#swap-composition").inert = true;
  setPromptExpanded(false);
  inspectorContent.scrollTop = 0; error(); syncButtons();
  await refresh(transition);
}
window.addEventListener("hashchange", switchPanel);
workflowSelect.addEventListener("change", () => {
  const next = WORKSPACES.find((item) => item.task === workspace.task && item.workflow === workflowSelect.value);
  if (next) location.hash = next.hash;
});
for (const link of workflowLinks) link.addEventListener("click", (event) => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
  const target = preferredWorkspace(workspaceForRoute(link.hash).task);
  if (target.hash === link.hash) return;
  event.preventDefault(); location.hash = target.hash;
});
function stopMotionIfNeeded() {
  if (!skipMotion()) return;
  clearGlassPointer();
  finishTitleMotion();
  for (const element of [...inspectorPanels, ...$$(".app-settings-panel")]) cancelTabAnimation(element);
  for (const animation of document.getAnimations()) if (animation.id === "glass-cue") animation.cancel();
}
reducedMotion.addEventListener("change", stopMotionIfNeeded);
glassCueMotion.addEventListener("change", (event) => {
  if (!event.matches) for (const animation of document.getAnimations()) {
    if (animation.id === "glass-cue") animation.cancel();
  }
});
const selectionGroups = ".header-nav, .inspector-nav, .segment-options, .mask-tool-modes, .app-settings-nav";
const selectionResize = new ResizeObserver((entries) => {
  for (const group of new Set(entries.map(({ target }) => target.closest(selectionGroups)))) syncSelectionIndicator(group);
});
for (const group of $$(selectionGroups)) {
  for (const element of [group, ...group.children]) selectionResize.observe(element);
}
for (const group of $$(".segment-options, .mask-tool-modes")) {
  group.addEventListener(group.matches(".segment-options") ? "change" : "click", () => syncSelectionIndicator(group));
}

const shutdownDialog = $("#shutdown-dialog");
const appSettingsButton = $("#app-settings-open");
const appSettingsDialog = $("#app-settings-dialog");
let appSettings;
appSettingsDialog.addEventListener("close", () => {
  appSettingsButton.setAttribute("aria-expanded", "false");
  appSettingsButton.focus({ preventScroll: true });
});
appSettingsButton.addEventListener("click", async ({ currentTarget: button }) => {
  if (shuttingDown || stopped) return;
  button.disabled = true;
  try {
    if (!appSettings) {
      const { createAppSettings } = await import("./app-settings.js");
      appSettings = createAppSettings({
        dialog: appSettingsDialog, api, appearance: window.arcshiftTheme, openSetup: reopenSetup,
        animate: animateTabContent, syncSelectionIndicator, refresh: () => refresh(), soundToggle,
        onPreferencesChange: (changes) => applyPreferences(changes, true),
      });
    }
    appSettingsButton.setAttribute("aria-expanded", "true");
    void appSettings.open();
  } catch (failure) { error(failure.message); }
  finally { button.disabled = false; }
});
const shutdownTitle = $("#shutdown-title");
const shutdownMessage = $("#shutdown-message");
const shutdownError = $("#shutdown-error");
const shutdownActions = $("#shutdown-actions");
function renderShutdownState(title, message, phase) {
  shutdownDialog.dataset.powerPhase = phase;
  shutdownTitle.querySelector(".heading-label").textContent = title;
  shutdownMessage.textContent = message;
  $("#shutdown-symbol").setAttribute("href", phase === "restarting" || phase === "restart-failed" ? "#heading-restart" : "#heading-power");
  shutdownActions.hidden = phase !== "ready";
  shutdownError.hidden = true;
}

function renderShutdownConfirmation() {
  renderShutdownState("Power options", "Shut down or restart Arcshift and ComfyUI. Running and queued jobs will be interrupted.", "ready");
}

async function waitForRestart(previousInstance) {
  const deadline = Date.now() + 200_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 750));
    try {
      const response = await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(2000) });
      if (!response.ok) continue;
      const health = await response.json();
      if (["arcshift", "workflow-studio"].includes(health.app) && health.instanceId && health.instanceId !== previousInstance) return health;
    } catch { /* The old process closes before the new listener starts. */ }
  }
  throw new Error("Arcshift did not come back online in time.");
}

async function restartWhenIdle(setupRestart, expectedVersion) {
  await workspaceState.flush();
  const { instanceId } = await api("/api/restart", { idleOnly: true });
  const health = await waitForRestart(instanceId);
  if (expectedVersion && health.appVersion !== expectedVersion) throw new Error("The new version did not start.");
  // A reopened wizard must resume only in the tab that requested the restart.
  if (setupRestart) history.replaceState({ ...history.state, setupRestart }, "");
  location.reload();
}

async function runPowerAction(restart) {
  if (shuttingDown || stopped) return;
  const interruptedTransition = workflowContent.some((column) => column.inert);
  const interruptedBoot = workflowGrid.hasAttribute("data-workspace-booting");
  shuttingDown = true; bootstrapVersion++; clearTimeout(pollTimer); syncButtons(); error();
  if (interruptedTransition) finishWorkspaceTransition(workspaceTransition);
  renderShutdownState(restart ? "Restarting Arcshift…" : "Shutting down…", "Stopping Arcshift and ComfyUI.", restart ? "restarting" : "stopping");
  shutdownTitle.focus();
  try {
    await workspaceState.flush();
    const result = await api(restart ? "/api/restart" : "/api/shutdown", {});
    stopped = true; clearInterval(elapsedTimer);
    await editMedia.stop().catch(() => {});
    jobs.length = 0; job = null; renderQueue();
    $("#connection-label").textContent = restart ? "Restarting" : "Stopped";
    $("#connection").className = `connection ${restart ? "checking" : "offline"}`;
    if (restart) {
      shutdownMessage.textContent = "Waiting for ComfyUI and Arcshift to come back online.";
      await waitForRestart(result.instanceId);
      location.reload();
    } else renderShutdownState("Arcshift and ComfyUI are shut down", "Run Start Arcshift.bat to start both services again.", "stopped");
  } catch (failure) {
    if (stopped) {
      renderShutdownState("Restart incomplete", "Run Start Arcshift.bat to bring both services online.", "restart-failed");
      $("#connection-label").textContent = "Offline"; $("#connection").className = "connection offline";
    } else {
      shuttingDown = false;
      if (!interruptedBoot || startupPoll) schedulePoll();
      renderShutdownConfirmation();
      if (interruptedBoot || interruptedTransition) void refresh();
    }
    shutdownError.textContent = failure.message;
    shutdownError.hidden = false;
    (stopped ? shutdownTitle : $("#shutdown-cancel")).focus();
  } finally { syncButtons(); }
}
$("#shutdown").addEventListener("click", () => {
  if (shuttingDown || stopped) return;
  renderShutdownConfirmation();
  shutdownDialog.showModal();
});
$("#shutdown-confirm").addEventListener("click", () => runPowerAction(false));
$("#restart-confirm").addEventListener("click", () => runPowerAction(true));
shutdownDialog.addEventListener("cancel", (event) => { if (shuttingDown || stopped) event.preventDefault(); });

$("#generation-form").addEventListener("submit", generate);
promptToggle.addEventListener("click", () => {
  const expanded = promptToggle.getAttribute("aria-expanded") === "false";
  setPromptExpanded(expanded);
  if (expanded) (promptFields.hidden ? $("#prompt") : promptParts[0].field).focus({ preventScroll: true });
});
for (const button of inspectorButtons) button.addEventListener("click", () => selectInspectorTab(button.dataset.inspectorTarget));
inspectorNav.addEventListener("keydown", (event) => {
  const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
  if (!keys.includes(event.key)) return;
  const tabs = inspectorButtons.filter((button) => !button.hidden);
  const current = tabs.indexOf(event.target);
  if (current < 0) return;
  event.preventDefault();
  const index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
    : (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  selectInspectorTab(tabs[index].dataset.inspectorTarget);
  tabs[index].focus();
});
let invalidScheduled = false;
document.addEventListener("invalid", (event) => {
  const field = event.target;
  if (field.form?.id !== "generation-form") return;
  event.preventDefault();
  if (invalidScheduled) return;
  invalidScheduled = true;
  queueMicrotask(() => {
    invalidScheduled = false;
    const section = field.closest("[data-inspector-panel]");
    if (section) selectInspectorTab(section.dataset.inspectorPanel);
    const collapsed = field.closest("[data-settings-collapsed]");
    if (collapsed) setSettingsExpanded(collapsed, true);
    for (let details = field.closest("details:not([open])"); details; details = details.parentElement.closest("details:not([open])")) details.open = true;
    error(field.validity.valueMissing ? "This field is required." : "Enter a valid value.");
    field.focus();
  });
}, true);
document.addEventListener("input", (event) => {
  const element = event.target;
  const path = element.dataset.setting;
  if (!path || !settings || (element.type === "radio" && !element.checked)) return;
  if (isTemperatureNumber(element) && !element.validity.valid) return;
  const value = element.type === "checkbox" ? element.checked : ["number", "range"].includes(element.type) || path === "processingMP" || path === "post.targetFps" || path === "segmentSeconds" ? Number(element.value) : element.value;
  if (panel === "video-edit" && path === "mode") videoEdit.switchMode(settings, value);
  else set(path, value);
  markChanged(element);
  if ((path === "lmEnabled" && !value) || (panel === "video" && (path === "mode" || (path === videoEnhanceSetting(settings) && !value)))) {
    pinnedPrompts.delete(workspace.id);
  }
  if (panel === "post" && path.startsWith("post.")) postMedia.changed(path);
  if (panel === "video-edit") videoEdit.changed(path);
  if (path === "lm.preset" && value !== "custom") {
    const preset = [...bootstrap.presets, ...(savedPresets["image-enhance"] || [])].find((item) => item.id === value);
    if (preset) { settings.lm.systemPrompt = preset.text; $("#system-prompt").value = preset.text; }
  }
  if (path === "lm.systemPrompt") { settings.lm.preset = "custom"; $("#system-preset").value = "custom"; }
  for (const sibling of $$(`[data-setting="${path}"]`)) if (sibling !== element && sibling.type !== "checkbox") setControl(sibling, value);
  if (panel === "video" && path === "mode" && bootstrap) renderEnhancePresets();
  syncControls(); saveSettings();
  if (panel === "video" && ["mode", "enhanceEnabled", "enhanceTextEnabled", "enhanceRefEnabled"].includes(path)) void loadVideoModels();
  if (panel === "character" && path === "describeImage") void loadCharacterModels();
  if (path === "lmEnabled") void loadImageModels();
  if (panel === "i2i" && path === "gridEnabled") void i2iMedia.load();
  if (workspace.task === "character" && path === "gridEnabled") syncCharacterLibrary();
  if (isMaskWorkspace() && ["processingMP", "maskEnabled", "maskAuto", "maskTarget", "maskMargin", "maskFeather", "maskModel"].includes(path)) editMedia.refresh();
});
document.addEventListener("change", (event) => {
  const element = event.target;
  if (isTemperatureNumber(element) && !element.validity.valid) setControl(element, get(element.dataset.setting));
  if (["lm.host", "lm.port"].includes(element.dataset.setting)) {
    if (panel === "video") void loadVideoModels();
    else void loadImageModels();
  }
  if (!event.isTrusted) return;
  if (element.matches(".switch input[type=checkbox]")) {
    playGlassCue(element.nextElementSibling, element.checked ? [
      { boxShadow: "inset 0 1px 2px #0007, 0 0 0 0 rgb(var(--switch-glow-rgb, 205 217 239) / 0)" },
      { boxShadow: "inset 0 1px 2px #0007, 0 0 9px 2px rgb(var(--switch-glow-rgb, 205 217 239) / .38)", offset: .22 },
      { boxShadow: "inset 0 1px 2px #0007, 0 0 14px 3px rgb(var(--switch-glow-rgb, 205 217 239) / 0)" },
    ] : null, 420);
  } else if (element instanceof HTMLSelectElement) acknowledgeChoice(element);
});
const updateSizePicker = setupSizePicker();
for (const row of $$("[data-dimensions]")) {
  const kind = row.dataset.dimensions;
  const prefix = kind === "image" ? "" : kind + "-";
  if (kind === "image") row.classList.add("dimensions");
  row.append($("#dimension-controls").content.cloneNode(true));
  const [width, height] = row.querySelectorAll("input");
  const swap = row.querySelector("button");
  swap.id = prefix + "swap-size";
  for (const [field, key] of [[width, "width"], [height, "height"]]) {
    Object.assign(field, kind === "image" ? { min: 16, max: 16384, step: 8 } : { min: 32, max: 4096, step: 32 });
    if (kind === "finish") field.name = key;
    else { field.dataset.setting = key; field.id = prefix + key; }
  }
  function applySize(w, h) {
    width.value = w; height.value = h;
    if (kind === "finish") return;
    Object.assign(settings, { width: width.valueAsNumber, height: height.valueAsNumber });
    syncControls(); saveSettings();
  }
  swap.onclick = () => {
    if (width.reportValidity() && height.reportValidity()) applySize(height.value, width.value);
  };
  if (kind !== "finish") row.previousElementSibling.onchange = ({ target }) => {
    if (target.value) applySize(...target.value.split(","));
  };
}
$("#swap-ratio").addEventListener("click", () => {
  const ratio = $('[data-setting="ratio"]');
  ratio.value = ratio.value.split(":").reverse().join(":");
  ratio.dispatchEvent(new Event("input", { bubbles: true }));
});
$("#reset-settings").addEventListener("click", () => {
  pinnedPrompts.delete(workspace.id);
  const { prompt, animationDraftId } = settings;
  const reset = { ...restoreProfile(bootstrap.defaults), prompt };
  if (["character", "character-swap", "video", "video-edit"].includes(panel)) {
    reset.characterProfileId = settings.characterProfileId;
    if (panel === "video-edit") {
      reset.mode = settings.mode;
      reset.target = settings.target;
      if (reset.mode !== "swap") reset.margin = 20;
    }
    Object.assign(settings, reset);
  } else settings = reset;
  if (panel === "video") settings.animationDraftId = animationDraftId;
  if (workspace.mode) settings.mode = workspace.mode;
  if (Array.isArray(settings.loras)) {
    loraPresetName = "";
    store("loraPreset", "");
  }
  profileSettings.set(workspace.id, settings);
  useAvailableModelChoices();
  renderForm(); saveSettings(); error();
  if (panel === "i2i") void i2iMedia.load();
});
$("#video-reset").addEventListener("click", () => $("#reset-settings").click());
$("#pruna-reset").addEventListener("click", () => $("#reset-settings").click());
$("#connection").addEventListener("click", () => refresh());
startupCoverRetry.addEventListener("click", () => retryStartupConnection?.());
$("#add-lora").addEventListener("click", () => openLoraPicker());
for (const button of $$("[data-close]")) button.addEventListener("click", () => $(`#${button.dataset.close}`).close());
$("#accept").addEventListener("click", () => decide("accept"));
$("#animate").addEventListener("click", animateImage);
$("#send-to-edit").addEventListener("click", () => sendPreview("edit"));
$("#send-to-video").addEventListener("click", () => sendPreview("video"));
$("#send-to-video-edit").addEventListener("click", () => sendPreview("video-edit"));
$("#swap-to-video-edit").addEventListener("click", () => {
  videoEdit.useCharacter(settings.characterProfileId);
  location.hash = "#video-edit";
});
$("#ve-reset").onclick = () => { videoEdit.changed("start"); $("#reset-settings").click(); };
$("#send-to-post").addEventListener("click", () => sendPreview("post"));
queueAutoApprove.addEventListener("change", () => {
  if (queueAutoApprove.disabled) return;
  const autoApprove = queueAutoApprove.checked;
  store(AUTO_APPROVE_KEY, autoApprove);
  workspaceEvents.postMessage({ autoApprove });
});
workspaceEvents.addEventListener("message", ({ data }) => {
  if (typeof data?.autoApprove === "boolean") {
    workspaceState.set(storageKey(AUTO_APPROVE_KEY), data.autoApprove, false);
    syncAutoApprove();
  }
  if (data?.preferences) void applyPreferences(data.preferences).catch(() => {});
  if (data?.savedImagesChanged) void refreshSavedImages();
});
window.addEventListener("focus", () => void refreshSavedImages());
$("#deny").addEventListener("click", () => decide("deny"));
$("#cancel").addEventListener("click", () => cancelJob(job));
workspaceModelButton.addEventListener("click", () => void openModelSetup());
$("#workspace-node-setup").addEventListener("click", () => void openModelSetup(true));
for (const button of $$("#swap-model-refresh, #post-model-refresh")) button.addEventListener("click", async () => {
  const label = button.querySelector("span");
  button.disabled = true;
  label.textContent = "Checking models…";
  try { await refresh(); }
  finally {
    label.textContent = "Refresh models";
    button.disabled = false;
  }
});
document.addEventListener("keydown", (event) => {
  if (!startupCover.hidden || document.querySelector("dialog[open], #video-templates:popover-open")) return;
  if (event.key === "Escape" && promptToggle.getAttribute("aria-expanded") === "true" && $("#compose-workspace").contains(event.target)) {
    event.preventDefault(); setPromptExpanded(false);
  }
  if (generateShortcut && (event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    if (!event.repeat && !isModelBlocked()) $("#generation-form").requestSubmit();
  }
});
$("#preview-image").addEventListener("error", () => { if (previewUrl) setPreviewStatus("Could not load the image. Check that ComfyUI is running and the file exists."); });
$("#preview-video").addEventListener("error", () => { if (!$("#preview-video").hidden) setPreviewStatus("Could not play the video. Check that ComfyUI is running and your browser supports its codec."); });

const panelActive = (name) => panel === name && !isModelBlocked();
editMedia = createEditMedia({ api, getSettings: () => isMaskWorkspace() ? settings : profileSettings.get("edit"), getCatalog: () => isMaskWorkspace() ? bootstrap?.catalog : null, isEdit: () => panelActive("edit"),
  isMaskWorkspace: () => isMaskWorkspace() && !isModelBlocked(), isQwen: () => panelActive("qwen"), onBusyChange: syncButtons,
  onSourceChange: (source) => { prunaMedia?.setSharedSource(source); qwenMedia?.setSharedSource(source); } });
i2iMedia = createI2iMedia({ api, getSettings: () => panel === "i2i" ? settings : profileSettings.get("i2i"), isActive: () => panelActive("i2i"), onBusyChange: syncButtons,
  onChange: () => store("settings", panel === "i2i" ? settings : profileSettings.get("i2i"), "i2i"),
  getSharedLibraryTarget: () => {
    if (!settings?.gridEnabled) return;
    if (panelActive("character")) return characterMedia.libraryTarget();
    if (panelActive("character-swap")) return swapMedia.libraryTarget();
  },
  view: read("libraryView", "i2i"), saveView: (view) => store("libraryView", view, "i2i"),
});
characterMedia = createCharacterMedia({ isActive: () => panelActive("character"), onBusyChange: i2iMedia.refresh });
characterProfiles = createCharacterProfiles({
  api, isActive: () => panelActive("character"), syncSelectionIndicator,
  onSelect: (profile) => {
    store("settings", profile, "character");
    if (panel === "character") syncButtons();
  },
});
swapMedia = createCharacterMedia({ panel: "character-swap", isActive: () => panelActive("character-swap"), onBusyChange: i2iMedia.refresh });
swapReferences = createSwapReferences({ isActive: () => panelActive("character-swap"), onChange: syncButtons });
swapProfiles = createSwapProfiles({
  api, isActive: () => panelActive("character-swap") || panelActive("video-edit") || (panelActive("video") && settings?.mode === "ref2va"),
  onStatus: (count, firstPhoto) => {
    if (panel === "video") videoMedia.setIdentityPictures(count, firstPhoto);
    else if (panel === "character-swap") swapReferences.setIdentityPictures(count || 1);
    syncButtons();
  },
  onSelect: (profile) => {
    store("settings", profile, profileSettings.get("video-edit") === profile ? "video-edit" : profileSettings.get("video") === profile ? "video" : "character-swap");
    if (profile === settings) syncButtons();
  },
});
videoEdit = createVideoEdit({ api, isActive: () => panelActive("video-edit"), profiles: swapProfiles, onChange: syncButtons,
  saveRange: profile => store("settings", profile, "video-edit"), fillSelect, setControl, editFrameMask: editMedia.editFrameMask });
postMedia = createPostMedia({ getSettings: () => (panel === "post" ? settings : null) || profileSettings.get("post"), isActive: () => panelActive("post"), onBusyChange: syncButtons, fillSelect, setControl, onChange: () => {
  if (panel === "post" && settings) { syncControls(); saveSettings(); }
  else store("settings", profileSettings.get("post"), "post");
} });
const videoDirector = createVideoDirector({
  read, store, preview: selectPreview, sync: syncButtons, currentId: () => job?.id,
  getSettings: () => structuredClone(settings),
  getCatalog: () => bootstrap?.catalog,
  finishClip: async (values) => queueJob(await api("/api/video/finish", { ...values, autoApprove: autoApproveEnabled(),
    unloadTextEncoder: settings.unloadTextEncoder, unloadH3: settings.unloadH3 })),
  importClip: async (values) => queueJob(await api("/api/video/import", { ...values, autoApprove: autoApproveEnabled() }, 120_000)),
  async renderSequence(id) {
    try { queueJob(await api("/api/video/sequence", { id })); }
    catch (failure) { error(failure.message, "#result-error"); }
  },
});
setupSoundtrack({
  api, queueJob, autoApproveEnabled, current: () => job,
  switchVersion(original) {
    const player = $("#preview-video");
    const time = player.ended ? 0 : player.currentTime, playing = !player.paused;
    const image = original ? job.state.originalVideo : (approval ?? job.state).images[0];
    showImage(image.url || savedImageUrl(image), "video");
    player.currentTime = time;
    if (playing) player.play().catch(() => {});
    $("#result-note").textContent = image.filename;
    syncButtons();
  },
});
videoMedia = createVideoMedia({ getSettings: () => panel === "video" ? settings : profileSettings.get("video"), isActive: () => panelActive("video") && !continuationSource, onBusyChange: syncButtons, fillSelect, setControl,
  previewVoice: async (values) => queueJob(await api("/api/generate", values)), onChange: () => {
  if (panel === "video") { syncControls(); saveSettings(); }
} });
const sequenceBuilder = setupSequenceBuilder({
  api, prepareVideo, videoEnhancement, getSettings: () => structuredClone(settings), getCatalog: () => bootstrap?.catalog,
  path: videoDirector.path, currentId: () => job?.id, stopped: () => shuttingDown || stopped,
  onChange(plan) {
    if (plan) videoDirector.restoreClips(plan.completed);
    if (plan?.job && !jobs.some((item) => item.id === plan.job.id)) {
      const following = job && job.id === plan.completed.at(-1)?.id;
      queueJob(plan.job);
      if (following && job.id !== plan.job.id) selectJob(plan.job.id);
    }
    syncButtons();
  },
  report: (message) => error(message, "#result-error"),
});
$("#plan-regenerate").onclick = async () => {
  if (!approval || deciding || !sequenceBuilder.canRegenerate(job?.id)) return;
  const previous = job;
  deciding = true; syncButtons();
  try {
    await sequenceBuilder.regenerate(approval.request_id);
    previous.reviewDecision = "deny";
    schedulePoll(100);
  }
  catch (failure) { error(failure.message, "#result-error"); }
  finally { deciding = false; syncButtons(); }
};
videoTemplates = setupVideoTemplates({ api, read, store, videoMedia, mode: () => continuationSource ? "continuation" : panel === "video" && settings?.mode });
prunaMedia = createPrunaMedia({ isActive: () => workspace.mode === "edit" && !isModelBlocked(), editMedia, onChange: syncButtons });
qwenMedia = createPrunaMedia({ qwen: true, isActive: () => panelActive("qwen"), editMedia, onChange: syncButtons });
refmodMedia = createPrunaMedia({ refmod: true, isActive: () => refmodDialog.open && !creatingRefmod, onChange: syncRefmodForm });
const clearGlassPointer = setupGlassPointer();
setupSettingsDisclosures();
setupUpdates({ api, restart: version => restartWhenIdle(null, version), stopped: () => stopped });
if (await setupFirstRun()) await refresh();
if (!stopped) elapsedTimer = setInterval(updateElapsed, 1000);
