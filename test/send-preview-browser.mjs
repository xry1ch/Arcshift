import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PRUNA_DEFAULTS } from "../pruna.mjs";
import { createApp } from "../server.mjs";
import { createImageLibraryFixture, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const fixture = await createImageLibraryFixture();
const directory = fixture.directory;
const presetsFile = join(directory, "presets.json");
const previewPng = makePng(128, 224);
const mock = createMockComfy({ previewPng, pruna: {
  models: [PRUNA_DEFAULTS.model], textEncoders: [PRUNA_DEFAULTS.textEncoder], vaes: [PRUNA_DEFAULTS.vae],
} });
mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}`, presetsFile, refmodUserDirectory: join(directory, "refmods") });
app.listen(0, "127.0.0.1"); await once(app, "listening");
const origin = `http://127.0.0.1:${app.address().port}`;
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge" });
  const page = await browser.newPage({ viewport: { width: 1650, height: 1000 } });
  const errors = [], writes = [], transferTypes = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() === "POST" && ["/api/generate", "/api/decision"].includes(url.pathname)) writes.push(url.pathname);
    if (url.pathname === "/api/image" && request.resourceType() === "fetch") transferTypes.push(url.searchParams.get("type"));
  });

  const send = page.locator("#send-preview");
  const menu = page.locator("#send-preview-options");
  const badge = (text) => page.waitForFunction((value) => document.querySelector("#preview-badge").textContent === value, text);
  const openMenu = async () => {
    if (!await menu.evaluate((element) => element.matches(":popover-open"))) await send.click();
    await page.locator("#send-preview-options:popover-open").waitFor();
  };
  const attach = async (target, hash, thumbnail) => {
    await openMenu();
    await page.locator(`#send-to-${target}`).click();
    await page.waitForURL(`${origin}/#${hash}`);
    if (target === "edit") {
      await page.locator('#inspector-tab-settings[aria-selected="true"]').waitFor();
      assert.equal(await page.locator("#inspector-tab-input").isVisible(), false);
      assert.equal(await page.locator("#compose-workspace #prompt").isVisible(), true);
    } else {
      await page.locator("#workflow-inspector #post-stack-status").waitFor();
      const selectedMedia = page.locator("#post-media-type input:checked");
      await selectedMedia.waitFor();
      assert.equal(await selectedMedia.inputValue(), thumbnail === "#post-source-video" ? "video" : "image");
    }
    await page.locator(`#compose-workspace ${thumbnail}`).waitFor();
    await page.waitForFunction((selector) => {
      const media = document.querySelector(selector);
      return (media.videoWidth ?? media.naturalWidth) > 0;
    }, thumbnail);
  };
  const submit = async () => {
    const generated = page.waitForResponse((response) => response.url() === `${origin}/api/generate` && response.request().method() === "POST");
    await page.locator("#generate").click();
    const response = await generated;
    assert.equal(response.status(), 200, await response.text());
    return (await response.json()).id;
  };

  await page.goto(`${origin}/#image-generation`);
  await page.locator("#startup-cover").waitFor({ state: "hidden" });
  await page.locator("#prompt").fill("A paper boat on a quiet pond.");
  assert.equal(await send.isVisible(), false);
  const id = await submit();
  mock.jobs.get(id).status = "approval";
  await badge("AWAITING APPROVAL");
  await send.waitFor();
  const offset = await page.locator("#review-toolbar").evaluate((toolbar) => {
    const bounds = toolbar.getBoundingClientRect();
    const buttons = [...toolbar.querySelectorAll("button")].filter((button) => button.getClientRects().length).map((button) => button.getBoundingClientRect());
    return Math.abs(Math.min(...buttons.map(({ left }) => left)) + Math.max(...buttons.map(({ right }) => right)) - bounds.left - bounds.right);
  });
  assert.ok(offset < 2, "The review actions are centered under the preview.");
  if (process.env.STUDIO_QA_ARTIFACTS) {
    await page.setViewportSize({ width: 1440, height: 960 });
    await openMenu();
    await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, "preview-send-menu-1440.png"), animations: "disabled" });
    await page.setViewportSize({ width: 1650, height: 1000 });
  }
  const row = page.locator(`#queue-${id}`);
  const returnToReview = async () => {
    await page.getByRole("link", { name: "Image Generation", exact: true }).click();
    await page.waitForURL(`${origin}/#image-generation`);
    await row.locator(".queue-select").click();
    await badge("AWAITING APPROVAL");
  };

  const mediaRoute = (url) => url.pathname === "/api/image";
  await page.route(mediaRoute, (route) => route.request().resourceType() === "fetch" ? route.fulfill({ status: 502 }) : route.continue());
  await openMenu();
  await page.locator("#send-to-edit").click();
  await page.locator("#result-error").waitFor();
  assert.equal(page.url(), `${origin}/#image-generation`);
  assert.equal(mock.jobs.get(id).status, "approval");
  assert.deepEqual(writes, ["/api/generate"]);
  await page.unroute(mediaRoute);

  await openMenu();
  await page.click("#send-to-video");
  await page.waitForURL(`${origin}/#video-generation`);
  await page.locator("#video-thumbnail").waitFor();
  assert.equal(await page.inputValue("#video-mode input:checked"), "i2va");
  assert.equal(mock.jobs.get(id).status, "approval");
  await returnToReview();
  await attach("edit", "image-edit", "#source-thumbnail");
  await returnToReview();
  await attach("post", "post-processing", "#post-source-image");
  assert.equal(mock.jobs.get(id).status, "approval");
  assert.equal(mock.jobs.size, 1);
  assert.equal(await row.count(), 1);
  assert.deepEqual(writes, ["/api/generate"]);
  assert.equal(mock.calls.some((call) => call.path === "/arcshift/image-approval/decision"), false);

  await page.locator("#post-remove").click();
  await returnToReview();
  await page.locator("#prompt").fill("A second boat waiting in the queue.");
  const next = await submit();
  const nextRow = page.locator(`#queue-${next}`);
  assert.equal(mock.jobs.get(next).status, "queued");
  await page.route((url) => mediaRoute(url) && url.searchParams.get("filename") === "approved.png",
    (route) => route.fulfill({ body: previewPng, contentType: "image/png" }));
  await page.locator("#accept").click();
  await row.waitFor({ state: "detached" });
  await nextRow.locator('.queue-status[data-state="running"]').waitFor();
  assert.equal(await page.locator("#preview-badge").textContent(), "SAVED");
  await page.getByRole("link", { name: "Image Edit", exact: true }).click();
  await page.waitForURL(`${origin}/#image-edit`);
  await page.waitForFunction(() => document.querySelector("#workflow-select").value === "klein" && !document.querySelector("#generation-form").inert);
  await page.locator("#workflow-select").selectOption("h3-image");
  await page.waitForURL(`${origin}/#image-edit-h3`);
  await page.getByRole("link", { name: "Image Generation", exact: true }).click();
  await page.waitForURL(`${origin}/#image-generation`);
  await openMenu();
  assert.equal(await page.locator("#send-to-edit").textContent(), "Image Edit");
  await attach("edit", "image-edit-h3", "#pruna-source-slot img");
  await page.locator("#pruna-source-slot .pruna-image-filename").filter({ hasText: "approved.png" }).waitFor();
  assert.equal(transferTypes.at(-1), "output");

  mock.jobs.get(next).status = "approval";
  await nextRow.locator('.queue-status[data-state="approval"]').waitFor();
  assert.equal(await page.locator("#preview-badge").textContent(), "SAVED");
  await attach("post", "post-processing", "#post-source-image");
  assert.equal(transferTypes.at(-1), "output");
  assert.equal(mock.jobs.get(id).status, "saved");
  assert.equal(mock.jobs.size, 2);
  assert.deepEqual(writes, ["/api/generate", "/api/generate", "/api/decision"]);
  await nextRow.locator(".queue-select").click();
  await badge("AWAITING APPROVAL");
  await nextRow.locator(".queue-cancel").click();
  await nextRow.waitFor({ state: "detached" });
  await page.getByRole("link", { name: "Image Edit", exact: true }).click();
  await page.waitForURL(`${origin}/#image-edit-h3`);
  await page.locator("#prompt").fill("Keep the composition of <Picture 1>.");
  const h3 = await submit();
  const graph = mock.jobs.get(h3).graph;
  assert.equal(graph.pruna_conditioning.class_type, "MiniMaxH3ImageConditioning");
  assert.deepEqual(graph.pruna_conditioning.inputs["images.image_1"], ["pruna_image_1", 0]);
  const editedSource = mock.uploads.get(graph.pruna_image_1.inputs.image);
  assert.ok(editedSource, "The transferred image was submitted as the H3 source");
  assert.deepEqual([editedSource.readUInt32BE(16), editedSource.readUInt32BE(20)], [128, 224]);
  const h3Row = page.locator(`#queue-${h3}`);
  await h3Row.locator(".queue-cancel").click();
  await h3Row.waitFor({ state: "detached" });

  if (process.env.STUDIO_POST_VIDEO) {
    mock.setVideo(await readFile(process.env.STUDIO_POST_VIDEO));
    await page.getByRole("link", { name: "Video Generation", exact: true }).click();
    await page.locator("#inspector-tab-input").click();
    await page.locator('#video-mode input[value="t2va"]').check();
    await page.locator("#prompt").fill("A paper boat drifting down the river.");
    const video = await submit();
    mock.jobs.get(video).status = "approval";
    await badge("AWAITING APPROVAL");
    await openMenu();
    assert.equal(await page.locator("#send-to-edit").isVisible(), false);
    assert.equal(await page.locator("#send-to-post").isVisible(), true);
    await attach("post", "post-processing", "#post-source-video");
    assert.equal(await page.locator("#post-source-image").isVisible(), false);
    assert.equal(mock.jobs.get(video).status, "approval");
    assert.equal(mock.jobs.size, 4);
    await page.locator("#accept").click();
    await badge("SAVED");
    await openMenu();
    assert.equal(await page.locator("#send-to-edit").isVisible(), false);
    await attach("post", "post-processing", "#post-source-video");
    await page.locator("#post-source-info").filter({ hasText: "approved.mp4" }).waitFor();
    assert.equal(transferTypes.at(-1), "output");
    assert.equal(mock.jobs.get(video).status, "saved");
    assert.deepEqual(writes, ["/api/generate", "/api/generate", "/api/decision", "/api/generate", "/api/generate", "/api/decision"]);
  }
  assert.deepEqual(errors, []);
  console.log(`Preview transfer checks passed for pending images, failed downloads, and saved images sent to MiniMax H3 Image${process.env.STUDIO_POST_VIDEO ? ", plus video" : ""}.`);
} finally {
  await browser?.close();
  await once(app.close(), "close");
  for (const socket of mock.sockets) socket.destroy();
  mock.server.close(); mock.server.closeAllConnections();
  await fixture.cleanup();
}
