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
const mock = createMockComfy({ extraLoras: MOTION_LORAS });
mock.server.listen(0, "127.0.0.1");
await once(mock.server, "listening");
const app = createApp({ comfyUrl: "http://127.0.0.1:" + mock.server.address().port,
  workspaceDirectory: fixture.directory, resolveStoragePaths: async () => ({ models }) });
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
