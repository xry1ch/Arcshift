import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { createCompletionSound } from "../public/completion-sound.js";

const original = globalThis.AudioContext;
let notes;
class TestAudioContext {
  state = "suspended";
  currentTime = 10;
  destination = {};
  async resume() { this.state = "running"; }
  createOscillator() {
    const note = { frequency: {}, connect() {}, disconnect() {}, start(at) { this.startAt = at; }, stop(at) { this.stopAt = at; } };
    notes.push(note); return note;
  }
  createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} }; }
}
beforeEach(() => { notes = []; globalThis.AudioContext = TestAudioContext; });
after(() => { if (original === undefined) delete globalThis.AudioContext; else globalThis.AudioContext = original; });

test("each completed generation chimes once, without repeating on polling, status retries or restoration", async () => {
  const sound = createCompletionSound(() => true);
  await sound.unlock();
  const entry = { state: { status: "running" } };
  for (const status of ["queued", "running", "saved", "failed", "discarded", "canceled", "mask-ready"]) sound.notify(entry, { status });
  assert.equal(notes.length, 0);
  sound.notify(entry, { status: "approval" });
  assert.equal(notes.length, 2);
  assert.ok(notes.every((note) => note.frequency.value > 0 && note.stopAt > note.startAt));
  sound.notify(entry, { status: "approval" });
  sound.notify(JSON.parse(JSON.stringify(entry)), { status: "approval" });
  assert.equal(notes.length, 2);
  sound.notify({ state: { status: "queued" } }, { status: "approval" });
  assert.equal(notes.length, 4);
});

test("disabled sound, pending cancellations and existing approvals stay silent", async () => {
  let enabled = false;
  const sound = createCompletionSound(() => enabled);
  const completedWhileMuted = { state: { status: "running" } };
  await sound.unlock();
  sound.notify(completedWhileMuted, { status: "approval" });
  enabled = true; await sound.unlock();
  sound.notify(completedWhileMuted, { status: "approval" });
  sound.notify({ cancelRequested: true, state: { status: "running" } }, { status: "approval" });
  sound.notify({ state: { status: "approval" } }, { status: "approval" });
  assert.equal(notes.length, 0);
  enabled = false;
  sound.notify({ state: { status: "running" } }, { status: "approval" });
  assert.equal(notes.length, 0);
});

test("unavailable or blocked browser audio never interrupts generation polling", async () => {
  delete globalThis.AudioContext;
  const unavailable = createCompletionSound(() => true);
  await unavailable.unlock();
  assert.doesNotThrow(() => unavailable.notify({ state: { status: "running" } }, { status: "approval" }));
  globalThis.AudioContext = class extends TestAudioContext { async resume() { throw new Error("Audio blocked"); } };
  const blocked = createCompletionSound(() => true);
  await blocked.unlock();
  assert.doesNotThrow(() => blocked.notify({ state: { status: "running" } }, { status: "approval" }));
  assert.equal(notes.length, 0);
});
