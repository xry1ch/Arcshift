import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createApp } from "../server.mjs";
import { createImageLibraryFixture, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const fixture = await createImageLibraryFixture();
const userDirectory = fixture.directory;
const presetsFile = join(userDirectory, "presets.json");
const models = ["default-vision", "another-vision"];
const mock = createMockComfy({ previewPng: makePng(128, 224), videoVisionModels: models });
mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}`, presetsFile, imageLibraryDirectory: join(userDirectory, "pasted") });
app.listen(0, "127.0.0.1"); await once(app, "listening");
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge" });
  const page = await browser.newPage({ viewport: { width: 1650, height: 1000 } });
  const errors = []; page.on("pageerror", (error) => errors.push(error.message));
  const prompt = page.locator("#prompt");
  const width = page.locator(".dimensions [data-setting=width]");
  const height = page.locator(".dimensions [data-setting=height]");
  const preset = page.locator("#resolution-preset");
  const submit = async () => {
    const result = page.waitForResponse((response) => response.url().endsWith("/api/generate") && response.request().method() === "POST");
    await page.locator("#generate").click();
    const response = await result;
    assert.equal(response.status(), 200, await response.text());
    return (await response.json()).id;
  };
  const ready = (title) => page.waitForFunction((name) => document.querySelector("#workspace-title").textContent === name &&
    document.querySelector("#startup-cover").hidden && !document.querySelector("#generation-form").inert, title);
  const switchTo = async (name) => {
    await page.getByRole("link", { name, exact: true }).click();
    await ready(name);
  };
  const openInspector = (section) => page.locator(`#inspector-tab-${section}`).click();
  const capture = async (name) => {
    if (!process.env.STUDIO_QA_ARTIFACTS) return;
    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, name), animations: "disabled" });
    await page.setViewportSize(viewport);
  };
  const chooseVideoMode = async (mode) => {
    await openInspector("input");
    await page.locator(`#video-mode input[value="${mode}"]`).check();
    await openInspector("enhance");
  };
  const saveEnhancePreset = async (button, name, systemPrompt) => {
    await page.locator(button).click();
    await page.locator("#enhance-preset-name").fill(name);
    await page.locator("#enhance-preset-text").fill(systemPrompt);
    await page.locator("#enhance-preset-save").click();
    await page.locator("#enhance-preset-dialog").waitFor({ state: "hidden" });
  };
  const deleteEnhancePreset = async (button) => {
    await page.locator(button).click();
    const dialog = page.locator("#delete-enhance-preset-dialog");
    await dialog.getByRole("button", { name: "Delete preset" }).click();
    await dialog.waitFor({ state: "hidden" });
  };
  const assertSize = async (w, h) => {
    assert.equal(await width.inputValue(), String(w)); assert.equal(await height.inputValue(), String(h));
    assert.equal(await preset.inputValue(), `${w},${h}`);
  };

  await page.goto(`http://127.0.0.1:${app.address().port}/#image-generation`);
  await page.waitForLoadState("networkidle");
  for (const panel of ["Image Generation", "Image 2 Image"]) {
    await switchTo(panel);
    await openInspector("settings");
    await preset.selectOption("768,1344"); await assertSize(768, 1344);
    await page.locator("#swap-size").click(); await assertSize(1344, 768);
    await page.locator("#swap-size").click(); await assertSize(768, 1344);
  }
  await switchTo("Image Generation");
  await page.reload(); await ready("Image Generation"); await assertSize(768, 1344);

  await page.route((url) => url.pathname === "/api/enhance/models",
    (route) => route.fulfill({ json: { models: ["text-fixture", "other-text"] } }));
  await openInspector("enhance");
  await page.getByRole("checkbox", { name: "Enhance image prompt" }).check();
  const imageModel = page.locator("#image-enhance-model");
  await imageModel.selectOption("text-fixture");
  const imageTemperature = page.locator('#lm-body input[type="number"][aria-label="Temperature value"]');
  await imageTemperature.fill("0.38");
  await page.locator("#lm-temperature").press("ArrowLeft");
  assert.equal(await imageTemperature.inputValue(), "0.37");
  await imageTemperature.fill("");
  assert.equal(await page.locator("#lm-temperature").inputValue(), "0.37");
  await imageTemperature.press("Tab");
  assert.equal(await imageTemperature.inputValue(), "0.37");
  await saveEnhancePreset("#image-enhance-new", "Still image", "First image direction.");
  await saveEnhancePreset("#image-enhance-edit", "Still image tuned", "Refine the image lighting.");
  await page.reload(); await ready("Image Generation"); await openInspector("enhance");
  assert.equal(await page.locator("#system-preset").inputValue(), "custom:still image tuned");
  assert.equal(await imageModel.inputValue(), "text-fixture");
  assert.equal(await imageTemperature.inputValue(), "0.37");
  await capture("enhance-image-1440.png");

  const original = "A paper boat on a quiet pond. " + "Leaves rustle around the reeds. ".repeat(5);
  await prompt.fill(original);
  const imageJob = await submit();
  const imageGraph = mock.jobs.get(imageJob).graph;
  assert.equal(imageGraph["19:10"].inputs.width, 768);
  assert.equal(imageGraph["19:10"].inputs.height, 1344);
  assert.equal(imageGraph["36"].inputs.model_identifier, "text-fixture");
  assert.equal(imageGraph["36"].inputs.temperature, 0.37);
  assert.equal(imageGraph["36"].inputs.system_message, "Refine the image lighting.");
  await deleteEnhancePreset("#image-enhance-delete");
  assert.equal(await page.locator("#system-preset").inputValue(), "custom");
  assert.equal(await page.locator("#image-enhance-edit").isDisabled(), true);
  await prompt.fill("A different draft.");
  mock.jobs.get(imageJob).status = "approval";
  await page.locator("#animate").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.setViewportSize({ width: 1650, height: 1000 });

  const mediaRoute = (url) => url.pathname === "/api/image";
  await page.route(mediaRoute, (route) => route.request().resourceType() === "fetch" ? route.fulfill({ status: 502 }) : route.continue());
  await page.locator("#animate").click();
  await page.locator("#result-error").waitFor();
  assert.match(await page.locator("#result-error").textContent(), /copy the preview/);
  assert.equal(mock.jobs.get(imageJob).status, "approval");
  assert.equal(await page.locator("#accept").isEnabled(), true);
  await page.unroute(mediaRoute);

  await page.locator("#animate").click();
  await ready("Video Generation");
  await openInspector("input");
  assert.equal(mock.jobs.get(imageJob).status, "discarded");
  assert.equal(mock.jobs.size, 1);
  assert.equal(mock.uploads.size, 0);
  assert.equal(await page.locator("#video-mode input:checked").inputValue(), "i2va");
  assert.equal(await prompt.inputValue(), original);
  assert.match(await page.locator("#video-source-name").textContent(), /128 × 224/);
  await page.reload(); await ready("Video Generation");
  assert.equal(await prompt.inputValue(), original);
  await prompt.fill("Edit the transferred direction.");
  await page.reload(); await ready("Video Generation");
  await openInspector("input");
  assert.equal(await prompt.inputValue(), "Edit the transferred direction.");
  assert.equal(await page.locator("#video-thumbnail").isVisible(), true);

  const enhance = page.getByRole("checkbox", { name: "Enhance video prompt" });
  await openInspector("enhance");
  assert.equal(await enhance.isChecked(), false);
  await enhance.check();
  const section = page.locator("#video-enhance");
  const model = page.locator("#video-enhance-model");
  await model.locator('option[value="another-vision"]').waitFor({ state: "attached" });
  assert.deepEqual(await model.locator("option").allTextContents(), ["Automatic", ...models]);
  await model.selectOption(models[1]);
  const videoTemperature = page.locator('#video-enhance-temperature-field input[type="number"]');
  await videoTemperature.fill("0.42");
  await videoTemperature.fill("-1");
  assert.equal(await page.locator("#video-enhance-temperature").inputValue(), "0.42");
  await videoTemperature.press("Tab");
  assert.equal(await videoTemperature.inputValue(), "0.42");
  await saveEnhancePreset("#video-enhance-new", "Motion", "First draft.");
  await saveEnhancePreset("#video-enhance-edit", "Motion", "Describe only motion in the frame.");
  await page.reload(); await ready("Video Generation");
  await openInspector("enhance");
  assert.equal(await enhance.isChecked(), true);
  assert.equal(await page.locator("#video-enhance-preset").inputValue(), "custom:motion");
  await model.locator('option[value="another-vision"]').waitFor({ state: "attached" });
  assert.equal(await model.inputValue(), models[1]);
  assert.equal(await videoTemperature.inputValue(), "0.42");
  await capture("enhance-video-1440.png");
  await chooseVideoMode("t2va");
  assert.equal(await section.isVisible(), true);
  assert.equal(await enhance.isChecked(), false);
  await enhance.check();
  assert.equal(await page.locator("#video-enhance-preset").inputValue(), "custom:motion");
  assert.equal(await prompt.getAttribute("required"), "");
  const beforeText = mock.uploads.size;
  const textJob = await submit();
  const textGraph = mock.jobs.get(textJob).graph;
  assert.equal(mock.uploads.size, beforeText);
  assert.equal(textGraph.h3_enhance.inputs.image, undefined);
  assert.equal(textGraph.h3_enhance.inputs.prompt, "Edit the transferred direction.");
  assert.equal(textGraph.h3_enhance.inputs.system_prompt, "Describe only motion in the frame.");
  assert.equal(textGraph.h3_enhance.inputs.temperature, 0.42);
  assert.equal(await prompt.inputValue(), "Edit the transferred direction.");
  const textRow = page.locator(`#queue-${textJob}`);
  await textRow.locator(".queue-cancel").click();
  await textRow.waitFor({ state: "detached" });
  await chooseVideoMode("i2va");
  assert.equal(await enhance.isChecked(), true);
  await prompt.fill("");
  const videoJob = await submit();
  const graph = mock.jobs.get(videoJob).graph;
  assert.equal(graph.h3_enhance.inputs.model, models[1]);
  assert.equal(graph.h3_enhance.inputs.temperature, 0.42);
  assert.equal(graph.h3_enhance.inputs.system_prompt, "Describe only motion in the frame.");
  assert.equal(graph.h3_enhance.inputs.prompt, "");
  assert.deepEqual(graph.h3_conditioning.inputs.prompt, ["h3_enhance", 0]);
  mock.send({ type: "executing", data: { prompt_id: videoJob, node: "h3_enhance" } });
  await page.locator("#working-label").filter({ hasText: /^Enhancing prompt…$/ }).waitFor();
  assert.equal(await prompt.inputValue(), "");
  await deleteEnhancePreset("#video-enhance-delete");
  assert.equal(await page.locator("#video-enhance-preset").inputValue(), "");
  await page.route((url) => url.pathname === "/api/video/vision-models",
    (route) => route.fulfill({ json: { models, temperatureSupported: false } }));
  await page.locator("#video-vision-refresh").click();
  await page.locator("#video-enhance-temperature-note").waitFor();
  assert.equal(await videoTemperature.isVisible(), false);
  assert.equal(await videoTemperature.isDisabled(), true);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  console.log("Animate, image dimensions, and image and video Enhance models, temperature and preset management passed browser checks.");
} finally {
  await browser?.close();
  await once(app.close(), "close");
  for (const socket of mock.sockets) socket.destroy();
  mock.server.close(); mock.server.closeAllConnections();
  await fixture.cleanup();
}
