import { randomUUID } from "node:crypto";
import { InputError, choice, number, text } from "./workflow.mjs";
import { VIDEO_CONTINUATION_CLASSES, videoLoras, videoPromptText, videoReferences } from "./video.mjs";
import { MAX_PLAN_CLIPS, MAX_VIDEO_SECONDS, VIDEO_CONTEXTS, maxExtension, videoFrames, videoEnhanceSetting, videoEnhanceFields } from "./public/video-size.js";

function validate(plan, models, references, available, from) {
  const { clips, loras, contextFrames, transition, sourceId } = plan;
  choice(plan.mode, ["auto", "review"], "Sequence mode");
  choice(contextFrames, VIDEO_CONTEXTS, "Context");
  choice(transition, ["native", "lock", "blend"], "Transition");
  if (!VIDEO_CONTINUATION_CLASSES.every((node) => models.nodes.includes(node))
    || (transition !== "native" && !models.nodes.includes("ArcshiftH3MaskedContext"))) {
    throw new InputError("Restart ComfyUI through Arcshift to load the selected H3 continuation nodes.");
  }
  if (!Array.isArray(clips) || clips.length <= from || clips.length > MAX_PLAN_CLIPS) {
    throw new InputError(`Plan at least one new clip and up to ${MAX_PLAN_CLIPS} clips in total.`);
  }
  videoLoras(loras, models);
  for (let i = from; i < clips.length; i++) {
    const clip = clips[i], start = !i && !sourceId;
    try {
      if (!text(clip?.prompt, "Prompt", 10000).trim()) throw new InputError("Describe what happens.");
      videoPromptText(clip.prompt, references);
      number(clip.duration, "Seconds", 1, start ? MAX_VIDEO_SECONDS : maxExtension(contextFrames), true);
      if (clip.loras !== undefined) videoLoras(clip.loras, models);
    } catch (error) { throw new InputError(`Clip ${i + 1} · ${error.message}`); }
  }
  if (sourceId ? available < contextFrames : clips.length > 1 && videoFrames(clips[0].duration) < contextFrames) {
    throw new InputError("Choose a shorter context or a longer first clip.");
  }
}

// Only the current shot belongs in ComfyUI. The rest depend on its approved AV state.
export function createVideoPlan({ catalog, videoSource, queueVideo, continueVideo, status, decide, stopping }) {
  let plan, settings, references, available, timer, closed = false;
  let pending = Promise.resolve();
  function serialize(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }
  function change(values) {
    plan = { ...plan, ...values, version: randomUUID() };
  }
  function schedule() {
    if (closed || timer || !plan?.job) return;
    timer = setTimeout(() => {
      timer = null;
      void serialize(advance).finally(schedule);
    }, 750);
    timer.unref();
  }

  async function queue(next, profile, retry = false) {
    if (closed || stopping()) throw new InputError("Studio is shutting down.", 503);
    const i = next.completed.length;
    const id = next.completed.at(-1)?.id ?? next.sourceId;
    const { prompt, duration, loras = next.loras } = next.clips[i];
    const shot = { prompt, duration, loras, queueLabel: `Clip ${i + 1}/${next.clips.length} · ${prompt}` };
    const job = id
      ? await continueVideo({ ...shot, id, contextFrames: next.contextFrames, transition: next.transition,
        enhance: { enabled: next.enhanceEnabled, ...videoEnhanceFields(profile) },
        unloadH3: profile.unloadH3, unloadTextEncoder: profile.unloadTextEncoder })
      : await queueVideo({ ...profile, ...shot, dialoguePreview: false, randomSeed: retry || profile.randomSeed });
    change({ ...next, job, error: "", paused: false });
    schedule();
  }

  async function advance() {
    if (!plan?.job || closed || stopping()) return;
    let state;
    try {
      state = await status(plan.job.id);
      if (closed || stopping()) return;
      if (state.status === "approval" && plan.mode === "auto") await decide(state.approval.request_id, "accept");
      if (plan.error) change({ error: "" });
    } catch (error) {
      // A lost response must never submit a second copy of the running shot.
      if (plan.error !== error.message) change({ error: error.message });
      return;
    }
    if (["queued", "running", "approval"].includes(state.status)) return;
    if (!state.clip) {
      const error = state.status === "saved" ? "No continuation state was saved."
        : state.status === "failed" ? state.error : "Clip canceled or discarded.";
      change({ job: null, paused: true, error });
      return;
    }
    // Publish the saved clip and the next job together. A client stops polling at job: null.
    const saved = { ...plan, completed: [...plan.completed, state.clip], job: null };
    if (saved.completed.length === plan.clips.length || saved.paused) return change(saved);
    try { await queue(saved, settings); }
    catch (error) { change({ ...saved, paused: true, error: error.message }); }
  }

  async function command(input) {
    if (input?.action === "start") {
      if (plan) throw new InputError("Close the current sequence before starting another.", 409);
      const { sourceId = null, settings: profile, mode, contextFrames, transition, loras, clips } = input;
      if (!profile || typeof profile !== "object" || Array.isArray(profile)) throw new InputError("Select video settings.");
      const source = sourceId === null ? null : await videoSource(sourceId);
      const refs = source ? source.profile.references : profile.mode === "ref2va" ? videoReferences(profile.references) : null;
      const next = { mode, sourceId, contextFrames, transition, loras, clips, completed: [],
        enhanceEnabled: profile[videoEnhanceSetting(profile)] === true };
      validate(next, await catalog(), refs, source?.frames, 0);
      await queue(next, profile);
      settings = profile;
      references = refs;
      available = source?.frames;
    } else {
      if (!plan || input?.version !== plan.version) throw new InputError("Sequence changed. Reopen Sequence Builder.", 409);
      const offset = plan.completed.length + (plan.job ? 1 : 0);
      if (input.action === "pause" && plan.job) {
        change({ paused: true });
      } else if (input.action === "regenerate" && plan.mode === "review" && plan.job) {
        const state = await status(plan.job.id);
        if (!input.requestId || state.approval?.request_id !== input.requestId) throw new InputError("This preview is no longer available.", 409);
        await decide(input.requestId, "deny");
        const paused = plan.paused;
        try {
          await queue(plan, settings, true);
          if (paused) change({ paused });
        } catch (error) { change({ job: null, paused: true, error: error.message }); }
      } else if (input.action === "end" && !plan.job) {
        plan = settings = references = available = null;
      } else if (input.action === "resume" || input.action === "update") {
        const from = number(input.from ?? offset, "First pending clip", plan.job ? offset : 0, offset, true);
        let next = plan;
        if (input.clips !== undefined) {
          if (!Array.isArray(input.clips)) throw new InputError("Enter the remaining clips.");
          const previous = plan.clips.slice(0, from).map((clip) => ({ loras: plan.loras, ...clip }));
          next = { ...plan, completed: plan.completed.slice(0, from), loras: input.loras ?? plan.loras, clips: [...previous, ...input.clips] };
          validate(next, await catalog(), references, available, from);
        }
        let profile = settings;
        if (input.enhance) {
          next = { ...next, enhanceEnabled: input.enhance.enabled === true };
          profile = { ...settings, [videoEnhanceSetting(settings)]: next.enhanceEnabled, ...videoEnhanceFields(input.enhance) };
        }
        if (input.action === "resume" && !plan.job) {
          if (next.completed.length === next.clips.length) throw new InputError("Choose a clip to regenerate.");
          await queue(next, profile, true);
        } else change({ ...next, paused: input.action === "update" && plan.paused });
        settings = profile;
      } else throw new InputError("This action is unavailable for the current clip.", 409);
    }
    return { plan };
  }

  return {
    command: (input) => serialize(() => command(input)),
    read: (version) => plan && version === plan.version ? { unchanged: true } : { plan: plan ?? null },
    automatic: (id) => plan?.job?.id === id && plan.mode === "auto",
    close() { closed = true; clearTimeout(timer); },
  };
}
