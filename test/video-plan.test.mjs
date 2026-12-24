import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../server.mjs";
import { VIDEO_DEFAULTS } from "../video.mjs";
import { createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const refModel = "minimax_h3_ref2va_pruned_bf16.safetensors";

async function studio(t) {
  const mock = createMockComfy({ pruna: { models: [refModel] } });
  mock.server.listen(0, "127.0.0.1");
  await once(mock.server, "listening");
  const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}` });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => {
    app.close(); app.closeAllConnections();
    for (const socket of mock.sockets) socket.destroy();
    mock.server.close(); mock.server.closeAllConnections();
  });
  const origin = `http://127.0.0.1:${app.address().port}`;
  async function call(data, path = "/api/video/plan") {
    const response = await fetch(origin + path, data && {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }
  async function waitFor(check) {
    for (let i = 0; i < 80; i++) {
      const { plan } = await call();
      if (check(plan)) return plan;
      await delay(80);
    }
    assert.fail("Sequence did not advance");
  }
  return { origin, call, waitFor, jobs: mock.jobs };
}

const start = { action: "start", mode: "auto", contextFrames: 39, transition: "blend",
  settings: { ...VIDEO_DEFAULTS, mode: "t2va" },
  loras: [{ name: "H3/other.safetensors", strength: 0.6, enabled: true }],
  clips: [{ prompt: "Walk.", duration: 4 }, { prompt: "Turn.", duration: 2, loras: [] }, { prompt: "Stop.", duration: 3 }],
};

test("Enhance follows a sequence, can be switched off on resume, and works for standalone continuations", async (t) => {
  const { call, jobs, waitFor } = await studio(t);
  const enhance = { enabled: true, enhanceModel: "other-vision-model", enhanceTemperature: 0.28, enhanceSystemPrompt: "Keep it short." };
  const { plan } = await call({ ...start, settings: { ...start.settings, ...enhance, enhanceTextEnabled: true } });
  const first = jobs.get(plan.job.id);
  assert.equal(first.graph.h3_enhance.inputs.prompt, "Walk.");
  first.status = "approval";
  const next = await waitFor((p) => p.completed.length === 1 && p.job);
  const second = jobs.get(next.job.id);
  const { system_prompt, ...inputs } = second.graph.h3_enhance.inputs;
  assert.match(system_prompt, /^Keep it short\.\n.*final frame/);
  assert.deepEqual(inputs, { model: enhance.enhanceModel, prompt: "Turn.", temperature: 0.28, image: ["h3_enhance_frame", 0] });
  assert.deepEqual(second.graph.h3_enhance_frame, { class_type: "ArcshiftLastVideoFrame", inputs: { filename: "approved.mp4", subfolder: "" } });
  await call({ action: "pause", version: next.version });
  second.status = "approval";
  const paused = await waitFor((p) => p.completed.length === 2);
  const { plan: last } = await call({ action: "resume", version: paused.version, enhance: { enabled: false } });
  assert.equal(jobs.get(last.job.id).graph.h3_enhance, undefined);
  const job = await call({ id: plan.job.id, prompt: "Jump.", duration: 3, enhance: { ...enhance, enhanceUseFirstFrame: false } }, "/api/video/continue");
  assert.equal(jobs.get(job.id).graph.h3_enhance_frame, undefined);
  assert.equal(jobs.get(job.id).graph.h3_enhance.inputs.image, undefined);
  assert.equal(jobs.get(job.id).graph.h3_enhance.inputs.prompt, "Jump.");
  assert.deepEqual(jobs.get(job.id).graph.h3_conditioning.inputs.prompt, ["h3_enhance", 0]);
});

test("Sequence reference tags are checked before submission and references follow the next shot", async (t) => {
  const { origin, call, jobs, waitFor } = await studio(t);
  const { name } = await fetch(origin + "/api/post-upload?kind=image&panel=video&purpose=reference", {
    method: "POST", headers: { "Content-Type": "image/png" }, body: makePng(256, 256),
  }).then((response) => response.json());
  const settings = { ...start.settings, mode: "ref2va", enhanceRefEnabled: true, refModel, references: [{ kind: "image", name }] };
  const clips = [{ prompt: "Look at <Picture 1>.", duration: 4 }, { prompt: "Turn to <Picture 2>.", duration: 4 }];
  await assert.rejects(call({ ...start, clips, settings }), /Clip 2.*Picture 2/);
  assert.equal(jobs.size, 0);
  clips[1].prompt = "Turn to <Picture 1>.";
  const { plan } = await call({ ...start, clips, settings, transition: "lock" });
  const first = jobs.get(plan.job.id);
  first.status = "approval";
  const next = await waitFor((p) => p.completed.length === 1 && p.job);
  const second = jobs.get(next.job.id);
  assert.deepEqual(second.graph.h3_ref_image_0, first.graph.h3_ref_image_0);
  assert.equal(second.graph.h3_enhance.inputs.prompt, "Turn to <Picture 1>.");
  assert.deepEqual(second.graph.h3_enhance.inputs.image, ["h3_enhance_frame", 0]);
  assert.equal(second.graph.h3_continue.inputs.transition, "lock");
});

test("Auto validates all shots, saves only its job, pauses, edits and resumes from the approved parent", async (t) => {
  const { call, jobs, waitFor } = await studio(t);
  await assert.rejects(call({ ...start, clips: [...start.clips, { prompt: " ", duration: 1 }] }), /Clip 4/);
  await assert.rejects(call({ ...start, clips: [...start.clips, { prompt: "Pan.", duration: 16 }] }), /Clip 4/);
  await assert.rejects(call({ ...start, contextFrames: 90, clips: [{ prompt: "Go.", duration: 1 }, ...start.clips] }), /shorter context/);
  assert.equal(jobs.size, 0);
  const { plan } = await call(start);
  await assert.rejects(call(start), /current sequence/);
  const first = jobs.get(plan.job.id);
  const other = await call({ ...start.settings, panel: "video", prompt: "Separate." }, "/api/generate");
  jobs.get(other.id).status = "approval";
  first.status = "approval";
  await call({ action: "pause", version: plan.version });
  const paused = await waitFor((p) => p.completed.length === 1);
  assert.equal(first.status, "saved");
  assert.equal(jobs.get(other.id).status, "approval");
  assert.equal(jobs.size, 2);
  assert.equal(paused.job, null);
  jobs.get(other.id).status = "discarded";
  const { plan: running } = await call({ action: "resume", version: paused.version, from: 1,
    clips: [{ ...start.clips[1], prompt: "Wave." }, start.clips[2]] });
  const second = jobs.get(running.job.id);
  assert.equal(second.graph.h3_conditioning.inputs.prompt, "Wave.");
  assert.equal(second.graph.h3_continue.inputs.transition, "blend");
  assert.equal(second.graph.h3_loras, undefined);
  assert.equal(second.graph.h3_continue.inputs.model_id, first.graph.h3_continue.inputs.model_id);
  second.status = "approval";
  const last = await waitFor((p) => p.completed.length === 2 && p.job);
  const third = jobs.get(last.job.id);
  assert.equal(third.graph.h3_loras.inputs.stack_data, first.graph.h3_loras.inputs.stack_data);
  third.status = "approval";
  const done = await waitFor((p) => p.completed.length === 3);
  assert.deepEqual(done.completed.map((c) => c.parent), [null, plan.job.id, running.job.id]);
  assert.equal(done.job, null);
  const cut = await call({ id: last.job.id }, "/api/video/sequence");
  assert.equal(JSON.parse(jobs.get(cut.id).graph["69"].inputs.clips).length, 3);
});

test("Review continues a selected clip, regenerates only the preview and recovers after failure", async (t) => {
  const { call, jobs, waitFor } = await studio(t);
  const source = await call({ ...start.settings, panel: "video", prompt: "Start." }, "/api/generate");
  jobs.get(source.id).status = "saved";
  await call(undefined, "/api/jobs/" + source.id);
  const { plan } = await call({ ...start, sourceId: source.id, mode: "review", clips: start.clips.slice(0, 2) });
  const shot = jobs.get(plan.job.id);
  shot.status = "approval";
  await delay(1000);
  assert.equal(shot.status, "approval");
  const regenerate = { action: "regenerate", version: plan.version, requestId: shot.approvalId };
  const retry = (await call(regenerate)).plan;
  await assert.rejects(call(regenerate), /changed/);
  assert.equal(shot.status, "discarded");
  const replacement = jobs.get(retry.job.id);
  assert.deepEqual(replacement.graph.h3_load_state, shot.graph.h3_load_state);
  replacement.status = "approval";
  await call({ id: retry.job.id, requestId: replacement.approvalId, decision: "accept" }, "/api/decision");
  const next = await waitFor((p) => p.completed.length === 1 && p.job);
  assert.equal(next.completed[0].parent, source.id);
  const failed = jobs.get(next.job.id);
  failed.status = "failed";
  failed.error = "Out of memory";
  const paused = await waitFor((p) => p.paused);
  assert.equal(paused.error, failed.error);
  const resumed = (await call({ action: "resume", version: paused.version })).plan;
  assert.deepEqual(jobs.get(resumed.job.id).graph.h3_load_state, failed.graph.h3_load_state);
});
