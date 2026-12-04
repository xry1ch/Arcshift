import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createApp } from "../server.mjs";
import { createMockComfy } from "./mock-comfy.mjs";

if (!process.env.STUDIO_POST_VIDEO) throw new Error("Set STUDIO_POST_VIDEO to a playable MP4; use a full-size clip to check video startup.");
const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const mock = createMockComfy(); mock.setVideo(await readFile(process.env.STUDIO_POST_VIDEO));
mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}` }); app.listen(0, "127.0.0.1"); await once(app, "listening");
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.STUDIO_BROWSER_PATH ? { executablePath: process.env.STUDIO_BROWSER_PATH } : { channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge" }) });
  const page = await browser.newPage();
  const errors = []; page.on("pageerror", (error) => errors.push(error.message));
  const submit = async () => {
    const pending = page.waitForResponse((response) => response.url().endsWith("/api/generate") && response.request().method() === "POST");
    await page.locator("#generate").click(); const response = await pending; assert.equal(response.status(), 200); return (await response.json()).id;
  };
  await page.goto(`http://127.0.0.1:${app.address().port}/#video-generation`); await page.waitForLoadState("networkidle");
  await page.locator("#inspector-tab-input").click();
  await page.locator('#video-mode input[value="t2va"]').check(); await page.locator("#prompt").fill("A playback check.");
  const id = await submit();
  await page.locator("#preview-video").evaluate((video) => {
    window.metadataLoads = 0;
    video.addEventListener("loadedmetadata", () => window.metadataLoads++);
  });
  mock.jobs.get(id).status = "approval";
  const player = page.locator("#preview-video"); await player.waitFor({ state: "visible" });
  assert.equal(await player.getAttribute("preload"), "auto");
  await page.waitForFunction(() => document.querySelector("#preview-video").readyState >= 2);
  const started = Date.now();
  await player.evaluate((video) => video.play());
  await page.waitForFunction(() => document.querySelector("#preview-video").currentTime > 0.2, {}, { timeout: 5000 });
  const startup = Date.now() - started;
  const polls = mock.calls.filter((call) => call.path === `/history/${id}`).length;
  await page.waitForFunction(() => document.querySelector("#preview-video").currentTime > 0.4);
  while (mock.calls.filter((call) => call.path === `/history/${id}`).length < polls + 2) await page.waitForResponse((response) => response.url().endsWith(`/api/jobs/${id}`));
  assert.equal(await page.evaluate(() => window.metadataLoads), 1, "Status polling must not reload the playing video.");
  await player.evaluate((video) => { video.pause(); video.currentTime = video.duration / 2; });
  await page.waitForFunction(() => !document.querySelector("#preview-video").seeking && document.querySelector("#preview-video").readyState >= 2);
  await player.evaluate((video) => { video.currentTime = 0; });
  await page.waitForFunction(() => !document.querySelector("#preview-video").seeking);
  await player.evaluate((video) => video.play());
  await page.waitForFunction(() => document.querySelector("#preview-video").currentTime > 0.2);
  const next = await submit();
  await page.locator(`#queue-${next} .queue-select`).click();
  await page.waitForFunction(() => {
    const video = document.querySelector("#preview-video");
    return video.hidden && video.paused && !video.hasAttribute("src") && video.readyState === HTMLMediaElement.HAVE_NOTHING && video.networkState !== HTMLMediaElement.NETWORK_LOADING;
  });
  await page.locator(`#queue-${id} .queue-select`).click();
  await page.waitForFunction(() => document.querySelector("#preview-video").readyState >= 2);
  await player.evaluate((video) => video.play());
  await page.waitForFunction(() => document.querySelector("#preview-video").currentTime > 0.2);
  assert.equal(await page.evaluate(() => window.metadataLoads), 2);
  assert.deepEqual(errors, []);
  console.log(`Media browser checks passed: first playback in ${startup} ms, no reload on polling, seeking, replay and release/reload on job changes.`);
} finally { await browser?.close(); app.close(); app.closeAllConnections(); for (const socket of mock.sockets) socket.destroy(); mock.server.close(); mock.server.closeAllConnections(); }
