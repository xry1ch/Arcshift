const endpoint = "/api/workspace/state";
const encoder = new TextEncoder();

const promptKeys = new Set([
  "target", "modeDrafts", "maskTarget", "prompt", "negative", "audioDescription", "systemPrompt", "enhanceSystemPrompt",
  "triggerWord", "character_trigger", "character_info", "additional_instructions",
  "appearance_override", "clothing_override", "pose_override", "background_override",
]);

export function withoutPrompts(settings) {
  return Object.fromEntries(Object.entries(settings ?? {}).filter(([key]) => !promptKeys.has(key))
    .map(([key, value]) => [key, value && typeof value === "object" && !Array.isArray(value)
      ? withoutPrompts(value) : value]));
}

export function draftSettings(settings, rememberPrompts, rememberMedia) {
  const clean = rememberPrompts ? settings : withoutPrompts(settings);
  if (rememberMedia) return clean;
  const { gridImage, animationDraftId, ...rest } = clean;
  return rest;
}

const queueFields = {
  id: "string", panel: "string", workspaceId: "string", seed: "number", autoApprove: "boolean",
  refmodCreation: "boolean", generationStarted: "number", generationFinished: "number",
  cancelRequested: "boolean", canceled: "boolean", reviewDecision: "string", soundNotified: "boolean",
};

export function persistedQueueJob(entry, rememberPrompts) {
  const job = {};
  for (const [key, type] of Object.entries(queueFields)) {
    if (typeof entry[key] === type) job[key] = entry[key];
  }
  if (rememberPrompts && typeof entry.label === "string") job.label = entry.label.slice(0, 100);
  const { status, node, error } = entry.state ?? {};
  if (typeof status === "string") {
    job.state = { status };
    if (status === "running" && (node === 69 || node === "69")) job.state.node = "69";
    if (status === "failed" && rememberPrompts && typeof error === "string") job.state.error = error.slice(0, 1000);
  }
  return job;
}

export async function loadWorkspaceState(onSaveError) {
  const response = await fetch(endpoint, { cache: "no-store", signal: AbortSignal.timeout(18_000) });
  if (!response.ok) throw new Error("Could not load your workspace.");
  const values = new Map(Object.entries(await response.json()).map(([key, value]) => [key, JSON.stringify(value)]));
  const pending = new Map();
  const pendingJobs = [];
  let saving;

  async function commit() {
    while (pending.size || pendingJobs.length) {
      const batch = new Map(pending);
      const jobs = pendingJobs.shift();
      pending.clear();
      const values = Object.fromEntries([...batch].map(([key, value]) => [key, JSON.parse(value)]));
      const body = JSON.stringify({ values, jobs });
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
          keepalive: encoder.encode(body).byteLength <= 60_000,
          signal: AbortSignal.timeout(8000),
        });
        await response.text();
        if (!response.ok) throw new Error("Could not save your workspace.");
      } catch (error) {
        for (const [key, value] of batch) if (!pending.has(key)) pending.set(key, value);
        if (jobs) pendingJobs.unshift(jobs);
        throw error;
      }
    }
  }

  function flush() {
    if (!saving && (pending.size || pendingJobs.length)) saving = commit().finally(() => { saving = undefined; });
    return saving || Promise.resolve();
  }

  const save = () => { void flush().catch(onSaveError); };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") save();
  });
  function sendPendingEdits() {
    if (!pending.size) return;
    const values = Object.fromEntries([...pending].map(([key, value]) => [key, JSON.parse(value)]));
    const body = new Blob([JSON.stringify({ values })], { type: "application/json" });
    if (body.size <= 60_000 && navigator.sendBeacon(endpoint, body)) pending.clear();
  }
  // On reload, a beacon first sent at pagehide can arrive after the next page reads its drafts.
  window.addEventListener("beforeunload", sendPendingEdits);
  window.addEventListener("pagehide", sendPendingEdits);

  return {
    read: (key) => JSON.parse(values.get(key) ?? "null"),
    set(key, value, persist = true) {
      const serialized = JSON.stringify(value);
      if (serialized !== undefined && values.get(key) !== serialized) {
        values.set(key, serialized);
        if (persist) pending.set(key, serialized);
        else pending.delete(key);
      }
      if (persist) save();
    },
    updateJobs(changes) {
      pendingJobs.push(structuredClone(changes));
      save();
    },
    flush,
  };
}
