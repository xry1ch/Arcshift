import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../server.mjs";
import { createImageLibraryFixture, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const fixture = await createImageLibraryFixture();
const mock = createMockComfy();
const setupProgressFile = join(fixture.directory, "onboarding.json");
await writeFile(setupProgressFile, JSON.stringify({
  stage: "complete", theme: "midnight", steps: { models: { files: [] }, edit: { files: [] }, video: { files: [] } },
  loraFolders: { global: true, folders: {} }, storage: { tabs: {}, galleryFolder: "" },
}));
await once(mock.server.listen(0, "127.0.0.1"), "listening");
const studio = createApp({
  comfyUrl: "http://127.0.0.1:" + mock.server.address().port, setupProgressFile,
  resolveStoragePaths: async () => ({ input: fixture.directory, output: fixture.directory, models: fixture.directory }),
  setup: { installation: async () => fixture.directory }, ...fixture.options,
});
await once(studio.listen(0, "127.0.0.1"), "listening");
const origin = "http://127.0.0.1:" + studio.address().port;
let browser;
try {
  browser = await chromium.launch({ channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge", headless: true });
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, reducedMotion: "no-preference" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.alerts = [];
    window.permissionRequests = 0;
    window.Notification = class {
      static permission = "default";
      static async requestPermission() {
        window.permissionRequests++;
        return this.permission = window.permissionAnswer || "granted";
      }
      constructor(title, options) { window.alerts.push({ title, ...options }); }
    };
    document.hasFocus = () => !window.inBackground;
  });
  const ready = async (path) => {
    await page.goto("about:blank");
    await page.goto(origin + "/" + path);
    await page.locator("#startup-cover").waitFor({ state: "hidden" });
    await page.getByText("ComfyUI connected", { exact: true }).waitFor();
  };
  const dialog = page.locator("#app-settings-dialog");
  const tab = (name) => dialog.getByRole("tab", { name, exact: true }).click();
  const toggle = (name) => dialog.getByRole("switch", { name, exact: true });
  const select = (name) => dialog.getByRole("combobox", { name, exact: true });
  const open = async (name) => {
    await page.locator("#app-settings-open").click();
    await dialog.locator("#app-settings-general:not([inert])").waitFor({ state: "attached" });
    await tab(name);
  };
  const save = async () => {
    await page.locator("#app-settings-save").click();
    await dialog.getByText("Changes saved.", { exact: true }).waitFor();
    await page.locator("#app-settings-close").click();
    await dialog.waitFor({ state: "hidden" });
  };
  const link = (hash) => page.locator(`.header-nav a[href="#${hash}"]`);
  const queue = "Queue & notifications";
  await ready("");
  await open(queue);
  await toggle("Desktop notifications").check();
  await toggle("Sound").check();
  await page.locator("#app-settings-cancel").click();
  assert.equal(await page.evaluate(() => permissionRequests), 0);
  assert.equal(await page.locator("#completion-sound").isChecked(), false);
  const peer = await context.newPage();
  peer.on("pageerror", (error) => errors.push(error.message));
  await peer.goto(origin + "/#image-edit");
  await peer.locator("#startup-cover").waitFor({ state: "hidden" });
  await page.bringToFront();
  await open("General");
  assert.equal(await select("Startup workspace").locator("option").count(), 8);
  await select("Startup workspace").selectOption("video-edit");
  await tab("Appearance");
  await toggle("Reduce animations").check();
  const visible = dialog.getByRole("group", { name: "Visible workspaces" });
  const checks = visible.getByRole("checkbox");
  assert.equal(await checks.count(), 7);
  for (const box of await checks.all()) if (await box.getAttribute("value") !== "video-edit") await box.uncheck();
  assert.ok(await visible.getByLabel("Video Edit", { exact: true }).isDisabled());
  await visible.getByLabel("Image Edit", { exact: true }).check();
  await tab("ComfyUI");
  await select("Free VRAM").selectOption("after-queue");
  await tab(queue);
  assert.equal(await select("Recent saves limit").inputValue(), "8");
  assert.equal(await toggle("Desktop notifications").isChecked(), false);
  await select("Recent saves limit").selectOption("16");
  await toggle("Sound").check();
  await toggle("Desktop notifications").check();
  assert.equal(await page.evaluate(() => permissionRequests), 0);
  await save();
  await page.waitForURL("**/#video-edit");
  assert.equal(await page.evaluate(() => permissionRequests), 1);
  assert.equal(await page.locator(".header-nav a:visible").count(), 2);
  assert.ok(await page.locator("#completion-sound").isChecked());
  assert.ok(await page.locator("html").evaluate((root) => root.hasAttribute("data-reduce-animations")));
  await peer.waitForFunction(() => document.querySelector("#completion-sound").checked
    && document.documentElement.hasAttribute("data-reduce-animations"));
  assert.equal(await peer.locator(".header-nav a:visible").count(), 2);
  assert.equal(new URL(peer.url()).hash, "#image-edit");
  await peer.bringToFront();
  await peer.locator("#completion-sound").uncheck();
  await peer.close();
  await page.waitForFunction(() => !document.querySelector("#completion-sound").checked);
  await ready("");
  assert.equal(new URL(page.url()).hash, "#video-edit");
  await open("Appearance");
  await tab(queue);
  assert.equal(await dialog.evaluate((node) => node.getAnimations({ subtree: true }).length), 0);
  assert.equal(await toggle("Sound").isChecked(), false);
  assert.equal(await select("Recent saves limit").inputValue(), "16");
  await page.locator("#app-settings-close").click();
  await ready("#image-generation");
  assert.ok(await link("image-generation").isVisible());
  await link("image-edit").click();
  await link("image-generation").waitFor({ state: "hidden" });
  const prompt = page.locator("#prompt");
  const source = page.locator("#source-thumbnail");
  await prompt.fill("First private direction");
  await page.locator("#source-file").setInputFiles({ name: "draft.png", mimeType: "image/png", buffer: makePng(192, 256) });
  await source.waitFor();
  await open("General");
  await toggle("Remember prompts").uncheck();
  await save();
  await ready("#image-edit");
  await source.waitFor();
  assert.equal(await prompt.inputValue(), "");
  await prompt.fill("Keep just this direction");
  await open("General");
  await toggle("Remember prompts").check();
  await toggle("Remember media").uncheck();
  await save();
  await ready("#image-edit");
  assert.equal(await prompt.inputValue(), "Keep just this direction");
  assert.equal(await source.isVisible(), false);
  await ready("#image-generation");
  await page.evaluate(() => { window.permissionAnswer = "denied"; });
  await open(queue);
  await select("Recent saves limit").selectOption("32");
  await toggle("Desktop notifications").check();
  await page.locator("#app-settings-save").click();
  await dialog.getByText("Other changes saved. Notification permission was not granted.", { exact: true }).waitFor();
  assert.ok(await toggle("Desktop notifications").isDisabled());
  await page.locator("#app-settings-close").click();
  await ready("#image-generation");
  await page.evaluate(() => { window.Notification = undefined; });
  await open(queue);
  assert.equal(await select("Recent saves limit").inputValue(), "32");
  assert.ok(await toggle("Desktop notifications").isDisabled());
  await dialog.getByText("This browser does not support desktop notifications.").waitFor();
  await page.locator("#app-settings-close").click();
  await ready("#image-generation");
  await page.evaluate(() => { Notification.permission = "granted"; });
  const submit = async () => {
    await prompt.fill("private draft");
    const response = page.waitForResponse((response) => response.url().endsWith("/api/generate"));
    await page.locator("#generate").click();
    const { id } = await (await response).json();
    return mock.jobs.get(id);
  };
  const first = await submit(), second = await submit();
  await page.evaluate(() => { window.inBackground = true; });
  first.status = "approval";
  await page.locator("#accept").waitFor();
  await page.waitForFunction(() => alerts.length === 1);
  await page.locator("#accept").click();
  await page.waitForFunction(() => document.querySelector("#queue-count").textContent === "1");
  second.status = "failed";
  second.error = "private error";
  await page.waitForFunction(() => alerts.length === 2);
  const last = await submit();
  last.status = "saved";
  await page.waitForFunction(() => alerts.length === 3);
  const alerts = await page.evaluate(() => window.alerts);
  assert.deepEqual(alerts.map(({ body }) => body), ["A result is ready for review.", "A job failed. Open the queue for details.", "Queue finished."]);
  assert.ok(!JSON.stringify(alerts).includes("private"));
  await page.evaluate(() => { window.inBackground = false; });
  const foreground = await submit();
  foreground.status = "approval";
  await page.locator("#accept").click();
  await page.waitForFunction(() => document.querySelector("#queue-count").textContent === "0");
  assert.equal(await page.evaluate(() => alerts.length), 3);
  const deadline = Date.now() + 8000;
  while (!mock.calls.some((call) => call.path === "/free")) {
    assert.ok(Date.now() < deadline, "ComfyUI should receive the VRAM release request");
    await delay(100);
  }
  assert.deepEqual(mock.calls.filter((call) => call.path === "/free").map((call) => call.data),
    [{ unload_models: true, free_memory: true }]);
  assert.deepEqual(errors, []);
  console.log("Settings passed for workspace links, draft privacy, motion, queue alerts and memory release.");
} finally {
  await browser?.close();
  for (const socket of mock.sockets) socket.destroy();
  for (const server of [studio, mock.server]) { server.close(); server.closeAllConnections(); }
  await fixture.cleanup();
}
