import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createApp } from "../server.mjs";
import { createImageLibraryFixture, createMockComfy, MOTION_LORAS } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const fixture = await createImageLibraryFixture();
const models = join(fixture.directory, "models"), name = MOTION_LORAS[1];
const path = join(models, "loras", name);
await mkdir(join(models, "loras", "H3", "Motion"), { recursive: true });
await writeFile(path, "fixture");
const cinematic = "H3/Motion/Cinematic_trnT_int8.safetensors";
const setupProgressFile = join(fixture.directory, "onboarding.json");
await writeFile(setupProgressFile, JSON.stringify({
  stage: "complete", theme: "midnight",
  steps: { models: { files: [] }, edit: { files: [] }, video: { files: [] } },
  loraFolders: { global: true, folders: {} }, storage: { tabs: {}, galleryFolder: "" },
}));
const mock = createMockComfy({ extraLoras: [...MOTION_LORAS, cinematic] });
mock.server.listen(0, "127.0.0.1");
await once(mock.server, "listening");
const app = createApp({ comfyUrl: "http://127.0.0.1:" + mock.server.address().port,
  setupProgressFile, workspaceDirectory: fixture.directory, resolveStoragePaths: async () => ({ models }) });
app.listen(0, "127.0.0.1");
await once(app, "listening");
let browser;
try {
  browser = await chromium.launch({ channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge" });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const shot = async (id, file) => {
    if (process.env.STUDIO_QA_ARTIFACTS) await page.locator(id).screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, file + ".png"), animations: "disabled" });
  };
  const open = async () => {
    await page.locator("#startup-cover").waitFor({ state: "hidden" });
    await page.click("#inspector-tab-loras");
    await page.click("#add-lora");
    await page.locator(".lora-card").first().waitFor();
  };
  const origin = "http://127.0.0.1:" + app.address().port;
  await page.goto(origin);
  await open();
  const card = page.locator(".lora-card").filter({ hasText: name });
  const search = page.locator("#lora-search");
  const checkNames = async (display) => {
    for (const query of ["Cinematic_trnT_int8", "Cinematic Trnt Int8", "H3/Motion trnt", cinematic]) {
      await search.fill(query);
      assert.equal(await page.locator(".lora-option strong").textContent(), display);
      assert.equal(await page.locator(".lora-option").getAttribute("title"), cinematic);
    }
    await search.fill("soft_light");
    assert.ok(await card.isVisible());
    await search.clear();
  };
  const toggleNames = async (enabled) => {
    await page.keyboard.press("Escape");
    await page.click("#app-settings-open");
    await page.click("#app-settings-tab-loras");
    const toggle = page.getByRole("switch", { name: "Normalize LoRA names" });
    await page.locator("#app-settings-loras:not([inert])").waitFor();
    assert.equal(await toggle.isChecked(), !enabled);
    await toggle.setChecked(enabled);
    await shot("#app-settings-dialog", "lora-names");
    await page.click("#app-settings-save");
    await page.getByText("Changes saved.", { exact: true }).waitFor();
    await page.click("#app-settings-cancel");
    await open();
  };
  assert.equal(await card.locator("strong").textContent(), "Soft Light");
  await checkNames("Cinematic Trnt Int8");
  await toggleNames(false);
  await checkNames("Cinematic_trnT_int8");
  await page.reload();
  await open();
  await checkNames("Cinematic_trnT_int8");
  await toggleNames(true);
  await checkNames("Cinematic Trnt Int8");
  await card.locator(".lora-favorite").click();
  await card.locator('[aria-pressed=true]').waitFor();
  assert.equal(await page.locator(".lora-option").first().getAttribute("title"), name);
  await card.locator(".lora-manage").click();
  await page.locator("#lora-editor").evaluate((editor, data) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], "cover.png", { type: "image/png" }));
    editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData }));
  }, makePng(420, 300).toString("base64"));
  await page.waitForSelector("#lora-cover img:visible");
  await page.fill("#lora-url", "https://civitai.com/models/123");
  await shot("#lora-editor", "lora-edit");
  await page.click("#lora-editor [type=submit]");
  await card.locator("a").waitFor();
  await page.goto(origin + "/#video-generation");
  await page.reload();
  await open();
  assert.equal(await page.locator(".lora-option").first().getAttribute("title"), name);
  assert.equal(await card.locator("a").getAttribute("href"), "https://civitai.com/models/123");
  await card.locator("img").evaluate((img) => img.decode());
  await shot("#lora-dialog", "lora-grid");
  for (const width of [390, 300]) {
    await page.setViewportSize({ width, height: 760 });
    assert.ok(await page.locator("#lora-options").evaluate((grid) => grid.scrollWidth <= grid.clientWidth));
    await shot("#lora-dialog", "lora-grid-" + width);
  }
  await card.locator(".lora-manage").click();
  await page.click("#lora-delete");
  await page.locator("#lora-confirm .preset-cancel").waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.close), "lora-confirm");
  await page.keyboard.press("Escape");
  assert.equal(await readFile(path, "utf8"), "fixture");
  await page.click("#lora-delete");
  await page.click("#lora-confirm [type=submit]");
  await card.waitFor({ state: "detached" });
  await assert.rejects(readFile(path), { code: "ENOENT" });
  assert.deepEqual(await (await page.request.get(origin + "/api/loras")).json(), {});
  assert.deepEqual(errors, []);
  console.log("LoRA library passed.");
} finally {
  await browser?.close();
  app.close(); app.closeAllConnections();
  for (const socket of mock.sockets) socket.destroy();
  mock.server.close(); mock.server.closeAllConnections();
  await fixture.cleanup();
}
