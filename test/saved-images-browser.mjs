import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createApp } from "../server.mjs";
import { createImageLibraryFixture, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const fixture = await createImageLibraryFixture();
const mock = createMockComfy();
const settingsFile = join(fixture.directory, "onboarding.json");
await writeFile(settingsFile, JSON.stringify({
  stage: "complete", theme: "midnight",
  steps: { models: { files: [] }, edit: { files: [] }, video: { files: [] } },
  loraFolders: { global: true, folders: {} }, storage: { tabs: {}, galleryFolder: "" },
}));
await writeFile(join(fixture.directory, "approved.png"), makePng(32, 48));
await once(mock.server.listen(0, "127.0.0.1"), "listening");
const createStudio = () => createApp({
  comfyUrl: "http://127.0.0.1:" + mock.server.address().port,
  setupProgressFile: settingsFile,
  resolveStoragePaths: async () => ({ input: fixture.directory, output: fixture.directory, models: fixture.directory }),
  setup: { installation: async () => fixture.directory },
  workspaceDirectory: fixture.directory,
  ...fixture.options,
});
let studio = createStudio(), browser;
await once(studio.listen(0, "127.0.0.1"), "listening");
const port = studio.address().port;
const origin = "http://127.0.0.1:" + port;
const firstPrompt = "A silver train in the snow with mountain peaks and a soft winter sunset";
const desktop = { width: 1366, height: 900 };
const narrowQueue = { width: 1220, height: 900 };
const pageErrors = [];
async function go(path) {
  const page = await browser.newPage({ viewport: desktop, reducedMotion: "reduce" });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(origin + "/#" + path);
  await page.locator("#startup-cover").waitFor({ state: "hidden" });
  await page.getByText("ComfyUI connected", { exact: true }).waitFor();
  return page;
}
const historyRow = (page, id) => page.locator(`.queue-history-row[data-id="${id}"]`);
async function assertHistoryLayout(row, showReuseLabel) {
  const open = row.locator(".queue-history-open");
  const reuse = row.locator(".queue-history-reuse");
  assert.equal(await reuse.getByText("Reuse", { exact: true }).isVisible(), showReuseLabel);
  assert.equal(await reuse.getAttribute("title"), "Reuse settings");
  const [rowBox, openBox, reuseBox] = await Promise.all([row.boundingBox(), open.boundingBox(), reuse.boundingBox()]);
  assert.ok(rowBox && openBox && reuseBox);
  assert.ok(openBox.x + openBox.width <= reuseBox.x + 1, "Open and Reuse must have separate hit areas");
  assert.ok(reuseBox.x + reuseBox.width <= rowBox.x + rowBox.width + 1, "Reuse must fit inside the row");
  assert.ok(Math.abs((reuseBox.y + reuseBox.height / 2) - (rowBox.y + rowBox.height / 2)) <= 2,
    "Reuse must be vertically centered alongside the saved image");
}
const openSettings = async (page) => {
  const request = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/setup" && response.ok());
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await request;
  const dialog = page.locator("#app-settings-dialog");
  await dialog.locator("#app-settings-general:not([inert])").waitFor({ state: "attached" });
  return dialog;
};
async function setSwitch(page, name, on) {
  const dialog = await openSettings(page);
  await dialog.getByRole("tab", { name: name === "Simplify queue" ? "Queue & notifications" : "General" }).click();
  await dialog.getByRole("switch", { name, exact: true }).setChecked(on);
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await dialog.getByText("Changes saved.", { exact: true }).waitFor();
  await page.locator("#app-settings-close").click();
}
const waitText = (page, selector, text) => page.waitForFunction(([selector, text]) => document.querySelector(selector)?.textContent === text, [selector, text]);
const control = (page, field) => page.locator('[data-setting="' + field + '"]:visible').first();
async function close(server) {
  if (!server?.listening) return;
  const closed = once(server, "close"); server.close(); server.closeAllConnections(); await closed;
}
async function submit(page, prompt) {
  await page.locator("#prompt").fill(prompt);
  const completed = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/generate");
  await page.locator("#generate").click();
  const response = await completed;
  assert.equal(response.status(), 200, await response.text());
  return response.json();
}

try {
  browser = await chromium.launch({ channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge", headless: true });
  const first = await go("image-generation");
  await waitText(first, "#generate-label", "Generate image");
  const original = await submit(first, firstPrompt);
  assert.ok(Number.isSafeInteger(original.seed));
  await waitText(first, "#generate-label", "Add to queue");
  const other = await submit(first, "A second queued image");
  await waitText(first, "#queue-count", "2");
  mock.jobs.get(original.id).status = "approval";
  await first.locator("#accept").click();
  const row = historyRow(first, original.id);
  await row.waitFor();
  assert.equal(await row.locator(".queue-title").textContent(), firstPrompt);
  assert.equal(await row.locator(".queue-history-seed").textContent(), "Seed " + original.seed);
  await first.waitForFunction(() => {
    const thumb = document.querySelector(".queue-history-thumb img");
    return thumb?.complete && thumb.naturalWidth > 0;
  });
  assert.match(await row.locator("img").getAttribute("src"), /\/api\/saved-image-thumbnail\?/);
  await assertHistoryLayout(row, true);
  await first.setViewportSize(narrowQueue);
  await assertHistoryLayout(row, false);
  await first.setViewportSize(desktop);
  await waitText(first, "#queue-count", "1");
  await first.locator("#queue-" + other.id + " .queue-cancel").click();
  await waitText(first, "#queue-count", "0");
  assert.equal(await row.count(), 1);
  await waitText(first, "#generate-label", "Generate image");

  const secondSave = await submit(first, "A second saved image");
  mock.jobs.get(secondSave.id).status = "approval";
  await first.locator("#accept").click();
  await historyRow(first, secondSave.id).waitFor();

  await first.close();
  await close(studio);
  studio = createStudio();
  await once(studio.listen(port, "127.0.0.1"), "listening");
  const restored = await go("image-edit");
  const archived = historyRow(restored, original.id);
  await archived.waitFor();
  const view = archived.getByRole("button", { name: "View saved image · " + firstPrompt, exact: true });
  const reuse = archived.getByRole("button", { name: "Reuse settings · " + firstPrompt, exact: true });
  const jobs = mock.jobs.size;
  await view.press("Enter");
  assert.equal(new URL(restored.url()).hash, "#image-edit");
  assert.equal(await view.getAttribute("aria-pressed"), "true");
  assert.match(await restored.locator("#preview-image").getAttribute("src"), /filename=approved\.png/);
  await restored.keyboard.press("Tab");
  assert.ok(await reuse.evaluate((button) => document.activeElement === button));
  await restored.keyboard.press("Space");
  await restored.waitForURL("**/#image-generation");
  const applied = archived.locator('.queue-history-reuse[data-state="applied"]');
  await applied.waitFor();
  assert.equal(await historyRow(restored, secondSave.id).locator('.queue-history-reuse[data-state="applied"]').count(), 0);
  await restored.getByRole("status").filter({hasText: "Settings loaded"}).waitFor();
  assert.equal(await restored.locator("#prompt").inputValue(), firstPrompt);
  assert.equal(await control(restored, "seed").inputValue(), String(original.seed));
  assert.equal(await control(restored, "randomSeed").isChecked(), false);
  assert.equal(mock.jobs.size, jobs);
  await applied.waitFor({ state: "hidden" });

  await setSwitch(restored, "Simplify queue", true);
  await restored.locator("#queue-history").waitFor({ state: "hidden" });
  await restored.reload();
  await restored.locator("#startup-cover").waitFor({ state: "hidden" });
  assert.equal(await restored.locator("#queue-history").isVisible(), false);
  await setSwitch(restored, "Simplify queue", false);
  await archived.waitFor();

  await setSwitch(restored, "Remember prompts", false);
  await archived.locator(".queue-title").getByText("Krea 2", { exact: true }).waitFor();
  await restored.locator("#prompt").fill("A separate draft");
  await archived.getByRole("button", { name: "Reuse settings · Krea 2" }).click();
  await restored.getByRole("status").filter({hasText: "Settings loaded"}).waitFor();
  assert.equal(await restored.locator("#prompt").inputValue(), "A separate draft");
  assert.equal(await control(restored, "seed").inputValue(), String(original.seed));
  assert.deepEqual(pageErrors, []);
  console.log("Queue history passed: compact and narrow rows, independent keyboard actions, per-row feedback, thumbnail, cancellation, restart, reuse, seed and privacy.");
} finally {
  await browser?.close();
  await close(studio);
  for (const socket of mock.sockets) socket.destroy();
  await close(mock.server);
  await fixture.cleanup();
}
