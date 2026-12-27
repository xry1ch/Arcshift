import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { createVramRelease } from "../vram-release.mjs";

const idle = { queue_running: [], queue_pending: [] };
const minute = 60_000;

function fixture(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const releases = [];
  const state = { queue: idle, busy: false, checks: 0 };
  const memory = createVramRelease(async (path, data) => {
    if (path === "/queue") {
      state.checks++;
      if (!state.queue) throw new Error("offline");
      return state.queue;
    }
    releases.push({ path, data });
  }, () => state.busy);
  const tick = async (ms) => { t.mock.timers.tick(ms); await setImmediate(); };
  return { memory, state, releases, tick };
}

test("VRAM release waits for the entire ComfyUI queue and runs only once per Arcshift batch", async (t) => {
  const { memory, state, releases, tick } = fixture(t);
  memory.submitted();
  await tick(minute);
  assert.equal(state.checks, 0);
  await memory.configure("after-queue");
  memory.queueChanged();
  await tick(minute);
  assert.equal(state.checks, 1);
  assert.equal(releases.length, 0);
  memory.submitted();
  memory.submitted();
  for (const queue of [null, {}, { ...idle, queue_running: [[0, "external"]] }, { ...idle, queue_pending: [[1, "other"]] }]) {
    state.queue = queue;
    await tick(15_000);
    assert.equal(releases.length, 0);
  }
  state.queue = idle;
  state.busy = true;
  await tick(5_000);
  assert.equal(releases.length, 0);
  state.busy = false;
  await tick(5_000);
  memory.queueChanged();
  await tick(minute);
  assert.deepEqual(releases, [{ path: "/free", data: { unload_models: true, free_memory: true } }]);
});

test("VRAM idle delays restart on new work, recheck the queue and stop when disabled", async (t) => {
  const { memory, state, releases, tick } = fixture(t);
  for (const minutes of [5, 15, 30]) {
    await memory.configure(String(minutes));
    memory.submitted();
    await tick(1500);
    await tick(minutes * minute - 1);
    assert.equal(releases.length, 0);
    memory.queueChanged();
    await tick(1500);
    state.queue = { ...idle, queue_running: [[0, "review"]] };
    await tick(minutes * minute);
    assert.equal(releases.length, 0);
    state.queue = idle;
    await tick(5000);
    await tick(minutes * minute - 1);
    assert.equal(releases.length, 0);
    await tick(1);
    assert.equal(releases.length, 1);
    releases.length = 0;
  }
  memory.submitted();
  await tick(1500);
  memory.configure("off");
  await tick(31 * minute);
  assert.equal(releases.length, 0);
});

test("enabling VRAM release during an existing batch only adopts Arcshift work", async (t) => {
  const { memory, state, releases, tick } = fixture(t);
  state.queue = { ...idle, queue_running: [[0, "external", {}, {}]] };
  await memory.configure("after-queue");
  state.queue = idle;
  await tick(5000);
  assert.equal(releases.length, 0);
  state.queue = { ...idle, queue_pending: [[1, "ours", {}, { framefield_panel: "video" }]] };
  await memory.configure("after-queue");
  state.queue = idle;
  await tick(1500);
  assert.equal(releases.length, 1);
});
