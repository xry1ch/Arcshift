import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { POST_DEFAULTS } from "../post.mjs";
import { createApp } from "../server.mjs";
import { DEFAULTS } from "../workflow.mjs";
import { createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

if (!process.env.STUDIO_POST_VIDEO) throw new Error("Set STUDIO_POST_VIDEO to a short playable MP4 test clip.");
const clip = await readFile(process.env.STUDIO_POST_VIDEO);
const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const mock = createMockComfy({ previewPng: makePng(642, 962) }); mock.setVideo(clip); mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
const presetDirectory = await mkdtemp(join(tmpdir(), "workflow-studio-photo-presets-"));
const presetsFile = join(presetDirectory, "presets.json");
const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}`, presetsFile, imageLibraryDirectory: join(presetDirectory, "pasted") }); app.listen(0, "127.0.0.1"); await once(app, "listening");
const origin = `http://127.0.0.1:${app.address().port}`;
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge" });
  const page = await browser.newPage({ viewport: { width: 1800, height: 1050 } });
  const failures = []; page.on("pageerror", (error) => failures.push(error.message));
  const waitFor = async (condition) => { for (let i = 0; i < 120; i++) { if (await condition()) return; await new Promise((resolve) => setTimeout(resolve, 100)); } throw new Error("Post Processing browser check timed out."); };
  const submit = async () => {
    const pending = page.waitForResponse((response) => response.url().endsWith("/api/generate") && response.request().method() === "POST");
    await page.locator("#generate").click(); const response = await pending;
    assert.equal(response.status(), 200, await response.text()); return (await response.json()).id;
  };
  const approve = async (id, accept = true) => {
    mock.jobs.get(id).status = "approval";
    await page.locator(`#queue-${id} .queue-select`).click();
    await page.locator("#accept").waitFor({ state: "visible" });
    await page.locator(accept ? "#accept" : "#deny").click();
    await waitFor(() => mock.jobs.get(id).status === (accept ? "saved" : "discarded"));
    await waitFor(() => page.locator(`#queue-${id}`).count().then((count) => count === 0));
  };
  const switchTo = async (name) => {
    await page.getByRole("link", { name, exact: true }).click();
    await waitFor(async () => await page.locator("#workspace-title").textContent() === name && !await page.locator("#generation-form").evaluate((form) => form.inert));
  };
  const scaleTo = async (value) => {
    await page.locator("#post-scale").focus(); await page.keyboard.press("Home");
    for (let step = 1; step < value; step += 0.25) await page.keyboard.press("ArrowRight");
  };
  const media = (name) => page.locator("#post-media-type").getByRole("radio", { name, exact: true });
  const captureInput = async (name) => {
    if (process.env.STUDIO_QA_ARTIFACTS) await page.locator("#compose-workspace").screenshot({
      path: join(process.env.STUDIO_QA_ARTIFACTS, "post-" + name + ".png"), animations: "disabled",
    });
  };
  const effect = (key) => page.getByRole("switch").and(page.locator(`[data-setting="post.effects.${key}"]`));
  const compare = page.getByRole("switch", { name: "Compare before and after", exact: true });
  const comparison = page.locator("#preview-comparison");
  const openEffect = async (key) => {
    const details = page.locator(`[data-post-effect="${key}"] details.post-effect-details`);
    if (!await details.evaluate((node) => node.open)) await details.locator(":scope > summary").click();
  };
  const resetFinish = async (editor, defaults) => {
    await editor.getByRole("button", { name: "Reset Photo Finish", exact: true }).click();
    assert.equal(await editor.getByLabel("Finish preset").inputValue(), "");
    const fields = await editor.locator("input[data-setting]").evaluateAll((inputs) =>
      inputs.map((input) => [input.dataset.setting.split(".").at(-1), input.type === "checkbox" ? input.checked : input.valueAsNumber]));
    for (const [key, value] of fields) {
      const expected = key === "seed" || key === "randomSeed" ? defaults[key] : 0;
      assert.equal(value, expected, key);
    }
  };
  const jobNode = (id, type) => {
    const nodes = Object.entries(mock.jobs.get(id).graph).filter(([, node]) => node.class_type === type);
    assert.equal(nodes.length, 1, `Job ${id} should have one ${type} node`);
    return nodes[0];
  };
  await page.goto(origin + "/#post-processing"); await page.locator("#startup-cover").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#workspace-title").textContent(), "Post Processing");
  assert.equal(await page.locator("#generate").isDisabled(), true);
  assert.equal(await page.locator("#prompt").isVisible(), false);
  assert.equal(await page.locator("#advanced").isVisible(), false);
  assert.equal(await page.locator("#compose-workspace #post-pick").isVisible(), true);
  assert.equal(await page.locator("#post-operation").count(), 0);
  assert.equal(await media("Image").isChecked(), true);
  await media("Video").check();
  assert.equal(await page.isVisible("#post-replace-options"), false);
  await captureInput("video-empty");
  await effect("enhanceAudio").check();
  await media("Image").check();
  await page.click("#post-reset");
  await media("Video").check();
  assert.ok(await effect("enhanceAudio").isChecked());
  await page.click("#post-reset");
  assert.ok(!await effect("enhanceAudio").isChecked());
  await page.click("#post-undo");
  assert.ok(await effect("enhanceAudio").isChecked());
  await effect("enhanceAudio").uncheck();
  await media("Image").check();
  assert.equal(await effect("upscale").isChecked(), false);
  assert.deepEqual(await page.locator("[data-post-effect]").evaluateAll((modules) => modules.map((module) => module.dataset.postEffect)),
    ["enhanceAudio", "upscale", "colors", "finish", "deflicker", "interpolation", "motionBlur", "colorSuite", "filmGrain", "downgrade", "watermark", "transitions", "optimize"], "The order matches the processing order");
  assert.equal(await effect("transitions").isVisible(), false);
  assert.equal(await effect("optimize").isVisible(), false);
  const postSeed = page.locator('[data-setting="post.seed"]');
  const randomPostSeed = page.getByRole("switch", { name: "Randomize seed", exact: true });
  const legacySettings = await page.request.post(origin + "/api/workspace/state", { data: {
    values: { "workflow-studio.post.settings": { post: { operation: "upscale", scale: 8 } } },
  } });
  assert.equal(legacySettings.status(), 200, await legacySettings.text());
  await page.reload(); await page.locator("#startup-cover").waitFor({ state: "hidden" });
  assert.equal(await effect("upscale").isChecked(), true);
  assert.equal(await effect("colors").isChecked(), false);
  assert.equal(await page.locator("#post-scale").isVisible(), false);
  await openEffect("upscale");
  assert.equal(await page.locator("#post-scale").inputValue(), "4");
  assert.equal(await page.locator("#post-scale-value").textContent(), "×4");
  assert.equal(await page.locator("#post-scale-stops option").count(), 13);
  await page.locator("#post-scale").focus(); await page.keyboard.press("End"); await page.keyboard.press("ArrowRight");
  assert.equal(await page.locator("#post-scale").inputValue(), "4");
  await scaleTo(2);
  await page.locator("#compose-workspace #post-source-drop").evaluate((target, base64) => {
    const dataTransfer = new DataTransfer();
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    dataTransfer.items.add(new File([bytes], "source.png", { type: "image/png" }));
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  }, makePng(321, 481).toString("base64"));
  await waitFor(() => page.locator("#generate").isEnabled());
  await effect("upscale").uncheck();
  assert.equal(await page.locator("#generate").isDisabled(), true);
  assert.match(await page.locator("#post-stack-status").textContent(), /enable.*effect/i);
  await effect("watermark").check();
  assert.equal(await page.locator("#generate").isDisabled(), true);
  await page.setInputFiles("#post-watermark-file", { name: "logo.png", mimeType: "image/png", buffer: makePng(90, 30) });
  await waitFor(() => page.locator("#generate").isEnabled());
  await page.locator('#post-watermark-position input[value="top-left"]').check();
  const mark = page.locator("#post-watermark-preview");
  await mark.waitFor();
  const first = await mark.boundingBox();
  await page.locator('#post-watermark-position input[value="bottom-right"]').check();
  const last = await mark.boundingBox();
  assert.ok(last.x > first.x && last.y > first.y);
  const inset = page.locator('[data-setting="post.watermarkOffset"][type="number"]');
  await inset.fill("50");
  const halfway = await mark.boundingBox();
  await inset.fill("100");
  const center = await mark.boundingBox();
  assert.ok(last.x > halfway.x && halfway.x > center.x && last.y > halfway.y && halfway.y > center.y);
  assert.ok(Math.abs(center.x - (first.x + last.x) / 2) < 2 && Math.abs(center.y - (first.y + last.y) / 2) < 2);
  if (process.env.STUDIO_QA_ARTIFACTS) await page.locator('[data-post-effect="watermark"]').screenshot({
    path: join(process.env.STUDIO_QA_ARTIFACTS, "watermark-offset.png"), animations: "disabled",
  });
  await page.click("#post-watermark-remove");
  assert.equal(await mark.isVisible(), false);
  await effect("watermark").uncheck();
  await page.locator('[data-post-effect="watermark"] summary').click();
  const initialPostSeed = await postSeed.inputValue();
  await effect("colors").check();
  assert.equal(await page.locator("#post-exposure").isVisible(), true, "Enabling an effect opens its controls");
  const exposure = page.locator('[data-setting="post.colors.exposure"][type="number"]');
  const colorsDisclosure = page.locator('[data-post-effect="colors"] summary');
  await exposure.fill("3");
  await colorsDisclosure.click();
  await page.locator("#generate").click();
  await exposure.waitFor();
  assert.equal(await exposure.evaluate((input) => document.activeElement === input), true);
  assert.match(await page.locator("#form-error").textContent(), /valid value/i);
  assert.equal(mock.jobs.size, 0, "Invalid values in an enabled effect prevent submission");
  await exposure.fill("0.6");
  assert.equal(await page.locator("#post-exposure").inputValue(), "0.6");
  const colors = await submit();
  assert.equal(mock.jobs.get(colors).graph.processed.inputs.exposure, 0.6);
  const imageName = mock.jobs.get(colors).graph.source.inputs.image;
  assert.equal(mock.uploads.get(imageName).readUInt32BE(16), 321); assert.equal(mock.uploads.get(imageName).readUInt32BE(20), 481);
  await effect("upscale").check();
  await openEffect("upscale");
  assert.equal(await postSeed.inputValue(), initialPostSeed, "An operation without a seed does not replace the displayed value");
  assert.equal(await page.locator("#post-scale").inputValue(), "2");
  assert.equal(await page.getByRole("slider", { name: "Upscale factor", exact: true }).count(), 1);
  assert.equal(await page.locator("#post-scale-value").textContent(), "×2");
  assert.equal(await page.locator('[data-setting="post.resolution"], [data-setting="post.maxResolution"]').count(), 0);
  assert.match(await page.locator("#post-output-size").textContent(), /321 × 481 → ≈ 642 × 962 px/);
  await scaleTo(1.25);
  assert.equal(await page.locator("#post-scale-value").textContent(), "×1.25");
  assert.match(await page.locator("#post-output-size").textContent(), /402 × 602 px/);
  await scaleTo(2.25);
  assert.equal(await page.locator("#post-scale").getAttribute("aria-valuetext"), "×2.25");
  await scaleTo(2);
  await colorsDisclosure.click();
  assert.equal(await page.locator("#post-exposure").isVisible(), false);
  assert.equal(await effect("colors").isChecked(), true);
  assert.match(await page.locator("#post-stack-status").textContent(), /2 effects enabled.*one job/i);
  const upscale = await submit();
  const [colorId, colorNode] = jobNode(upscale, "ArcshiftImageProcessing");
  assert.equal(colorNode.inputs.exposure, 0.6);
  assert.deepEqual(colorNode.inputs.image, [jobNode(upscale, "SeedVR2VideoUpscaler")[0], 0]);
  assert.deepEqual(mock.jobs.get(upscale).graph["47"].inputs.images, [colorId, 0]);
  const upscaleSeed = mock.jobs.get(upscale).graph.upscale.inputs.seed;
  await waitFor(async () => await postSeed.inputValue() === String(upscaleSeed));
  assert.equal(await randomPostSeed.isChecked(), true);
  await randomPostSeed.uncheck();
  assert.equal(await postSeed.inputValue(), String(upscaleSeed));
  assert.ok(await postSeed.evaluate((field) => field.checkValidity()), "The random Post seed can be reused as a fixed seed");
  await scaleTo(1.5);
  assert.equal(mock.jobs.get(upscale).graph.upscale_size.inputs["values.c"], 2);
  await approve(colors, false); await approve(upscale);

  const imageEngine = page.getByRole("group", { name: "Image upscaler", exact: true });
  const modelEngine = imageEngine.getByRole("radio", { name: "Model Upscaler" });
  const preset = (name) => page.locator("#post-model-presets").getByRole("radio", { name, exact: true });
  const model = page.locator("#post-upscale-model");
  assert.ok(await imageEngine.getByRole("radio", { name: "SeedVR2" }).isChecked());
  await modelEngine.check();
  assert.equal(await page.locator("#post-seedvr-options").isVisible(), false);
  assert.equal(await page.locator("#post-seed-row").isVisible(), false);
  assert.equal(await model.locator("option").count(), 4);
  assert.ok(await preset("Realistic").isChecked());
  assert.equal(await model.inputValue(), "Photo\\4xNomos8kHAT-L_otf.pth");
  await preset("Sharp").check();
  assert.equal(await model.inputValue(), "4x-UltraSharpV2.pth");
  assert.equal(await page.locator("#post-output-size").textContent(), "321 × 481 → 482 × 722 px");
  if (process.env.STUDIO_QA_ARTIFACTS) await page.locator('[data-post-effect="upscale"]').screenshot({
    path: join(process.env.STUDIO_QA_ARTIFACTS, "post-model.png"), animations: "disabled",
  });
  await model.selectOption("4x_foolhardy_Remacri.pth");
  assert.ok(await preset("Natural").isChecked());
  await model.selectOption("Custom/2x-photo.safetensors");
  assert.equal(await page.locator("#post-model-presets input:checked").count(), 0);
  const custom = await submit();
  const customGraph = mock.jobs.get(custom).graph;
  assert.equal(customGraph.upscale_model.inputs.model_name, "Custom/2x-photo.safetensors");
  assert.equal(customGraph.upscale_resize.inputs.width, 482);
  assert.deepEqual(customGraph.processed.inputs.image, ["alpha", 0]);
  await approve(custom);
  await page.reload(); await page.locator("#startup-cover").waitFor({ state: "hidden" });
  await openEffect("upscale");
  assert.ok(await modelEngine.isChecked());
  assert.equal(await model.inputValue(), "Custom/2x-photo.safetensors");
  await imageEngine.getByRole("radio", { name: "SeedVR2" }).check();
  assert.equal(await postSeed.inputValue(), String(upscaleSeed));

  await switchTo("Image Generation");
  await page.locator("#inspector-tab-settings").click();
  await page.locator('[data-setting="finishEnabled"][aria-label="Enable Photo Finish"]').check();
  const generationFinish = page.locator('[data-finish-settings="finish"]');
  const generationPreset = generationFinish.locator("[data-finish-preset]");
  await generationPreset.selectOption("builtin:Soft daylight");
  assert.equal(await generationFinish.getByRole("slider", { name: "Strength", exact: true }).inputValue(), "55");
  assert.equal(await generationFinish.getByRole("spinbutton", { name: "Strength value", exact: true }).inputValue(), "55");
  assert.equal(await generationFinish.locator("[data-finish-delete]").isDisabled(), true);
  await generationFinish.getByRole("spinbutton", { name: "Warmth value", exact: true }).fill("17");
  assert.equal(await generationFinish.getByRole("slider", { name: "Warmth", exact: true }).inputValue(), "17");
  const presetName = "Shared portrait finish";
  await generationFinish.locator("[data-finish-save]").click();
  assert.equal(await page.locator("#save-preset-title .heading-label").textContent(), "Save Photo Finish preset");
  await page.locator("#lora-preset-name").fill(presetName);
  await page.locator("#confirm-save-lora-preset").click();
  await page.locator("#save-preset-dialog").waitFor({ state: "hidden" });
  const savedFinish = JSON.parse(await readFile(presetsFile, "utf8")).finish[0];
  assert.equal(savedFinish.name, presetName);
  assert.equal(savedFinish.finish.warmth, 17);
  assert.equal("seed" in savedFinish.finish, false);
  await generationFinish.getByRole("switch", { name: "Randomize Finish seed" }).uncheck();
  await generationFinish.getByRole("spinbutton", { name: "Finish seed", exact: true }).fill("42424");
  await resetFinish(generationFinish, DEFAULTS.finish);
  assert.equal(await page.locator('[data-setting="finishEnabled"][aria-label="Enable Photo Finish"]').isChecked(), true);

  await switchTo("Post Processing");
  await effect("upscale").uncheck();
  await effect("colors").uncheck();
  await effect("finish").check();
  await openEffect("finish");
  assert.equal(await media("Image").isChecked(), true);
  assert.equal(await page.locator("#post-seed-row").isVisible(), false);
  const postFinish = page.locator('#workflow-inspector [data-finish-settings="post.finish"]');
  const postPreset = postFinish.locator("[data-finish-preset]");
  const finishSeed = postFinish.getByRole("spinbutton", { name: "Finish seed", exact: true });
  const randomFinishSeed = postFinish.getByRole("switch", { name: "Randomize Finish seed", exact: true });
  const finishWarmth = postFinish.getByRole("spinbutton", { name: "Warmth value", exact: true });
  await randomFinishSeed.uncheck();
  await finishSeed.fill("42424");
  await postPreset.selectOption(`user:${presetName}`);
  assert.equal(await finishWarmth.inputValue(), "17");
  assert.equal(await randomFinishSeed.isChecked(), false);
  assert.equal(await finishSeed.inputValue(), "42424");
  await randomFinishSeed.check();
  const finish = await submit();
  const finishJobTitle = page.locator(`#queue-${finish} .queue-title`);
  await finishJobTitle.waitFor();
  assert.equal(await finishJobTitle.textContent(), "Image · Photo Finish · source.png");
  assert.equal(await page.locator(`#queue-${finish} .queue-select`).getAttribute("title"), "Post Processing · Image · Photo Finish · source.png");
  const finishGraph = mock.jobs.get(finish).graph;
  assert.equal(finishGraph["48"].class_type, "ArcshiftPhotoFinish");
  assert.equal(finishGraph["48"].inputs.warmth, 17);
  const usedFinishSeed = finishGraph["48"].inputs.seed;
  await waitFor(async () => await finishSeed.inputValue() === String(usedFinishSeed));
  await randomFinishSeed.uncheck();
  assert.equal(await finishSeed.inputValue(), String(usedFinishSeed));
  assert.deepEqual(finishGraph["47"].inputs.images, ["48", 0]);
  if (process.env.STUDIO_QA_ARTIFACTS) {
    mock.jobs.get(finish).status = "approval";
    await page.locator("#accept").waitFor();
    await page.locator(".inspector-content").evaluate((content) => { content.scrollTop = 0; });
    await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, "post-photo-finish-1800.png"), animations: "disabled" });
  }
  await approve(finish);
  const fixedFinish = await submit();
  assert.equal(mock.jobs.get(fixedFinish).graph["48"].inputs.seed, usedFinishSeed, "Photo Finish reuses its locked seed");
  await approve(fixedFinish, false);
  await resetFinish(postFinish, POST_DEFAULTS.post.finish);
  assert.equal(await effect("finish").isChecked(), true);
  assert.equal(await effect("upscale").isChecked(), false);
  assert.equal(await page.locator("#post-scale").inputValue(), "1.5");
  await postPreset.selectOption(`user:${presetName}`);
  await randomFinishSeed.uncheck();
  await finishSeed.fill(String(usedFinishSeed));
  await postFinish.locator("[data-finish-delete]").click();
  assert.equal(await page.locator("#delete-preset-title .heading-label").textContent(), "Delete Photo Finish preset");
  await page.locator('#delete-preset-form button[type="submit"]').click();
  await page.locator("#delete-preset-dialog").waitFor({ state: "hidden" });
  assert.deepEqual(JSON.parse(await readFile(presetsFile, "utf8")).finish, []);
  await page.reload(); await page.locator("#startup-cover").waitFor({ state: "hidden" });
  assert.equal(await effect("finish").isChecked(), true);
  await openEffect("finish");
  assert.equal(await postPreset.inputValue(), "");
  assert.equal(await postPreset.locator(`option[value="user:${presetName}"]`).count(), 0);
  assert.equal(await finishWarmth.inputValue(), "17");
  assert.equal(await finishSeed.inputValue(), String(usedFinishSeed));

  await page.locator("#post-file").setInputFiles({ name: "sample.mp4", mimeType: "video/mp4", buffer: clip });
  await waitFor(() => media("Video").isChecked());
  await waitFor(() => page.locator("#post-source-video").evaluate((video) => video.readyState > 0));
  await page.waitForFunction(() => {
    const effects = document.querySelector("#post-image-effects");
    return effects.inert && effects.getBoundingClientRect().height === 0 && getComputedStyle(effects).visibility === "hidden";
  });
  assert.equal(await page.locator("#generate").isDisabled(), true);
  assert.deepEqual(await page.locator("[data-post-effect]:visible").evaluateAll((modules) => modules.map((module) => module.dataset.postEffect)),
    ["enhanceAudio", "upscale", "deflicker", "interpolation", "motionBlur", "colorSuite", "filmGrain", "downgrade", "watermark", "transitions", "optimize"], "Video only displays compatible effects");
  const mockVideoPicker = () => page.evaluate((base64) => {
    const file = new File([Uint8Array.fromBase64(base64)], "sample.mp4");
    window.showOpenFilePicker = async () => [{
      name: file.name, requestPermission: async () => "granted", getFile: async () => file,
      createWritable: async () => ({
        write: async (result) => { window.writtenBytes = result.size; },
        close: async () => { window.closedWriter = true; },
      }),
    }];
  }, clip.toString("base64"));
  await mockVideoPicker();
  await effect("optimize").check();
  const compression = page.getByRole("group", { name: "Compression preset" });
  assert.ok(await compression.getByRole("radio", { name: "Quality" }).isChecked());
  await compression.getByRole("radio", { name: "Compact" }).check();
  assert.match(await page.textContent("#post-optimize-hint"), /Strongest/);
  await page.check("#post-replace-original");
  await waitFor(() => page.isEnabled("#post-replace-original"));
  assert.match(await page.textContent("#post-replace-hint"), /only if/);
  if (process.env.STUDIO_QA_ARTIFACTS) await page.locator('[data-post-effect="optimize"]').screenshot({
    path: join(process.env.STUDIO_QA_ARTIFACTS, "post-optimize.png"), animations: "disabled",
  });
  const optimized = await submit();
  assert.equal(mock.jobs.get(optimized).graph["47"].inputs.optimize_crf, 24);
  mock.jobs.get(optimized).status = "approval";
  await page.locator("#result-note").filter({ hasText: "Similar size" }).waitFor();
  await effect("optimize").uncheck();
  await approve(optimized);
  await page.locator("#post-replace-result").filter({ hasText: "Original kept" }).waitFor();
  assert.equal(await page.evaluate(() => window.writtenBytes), undefined);
  await effect("colorSuite").check();
  await page.locator("#grade-frame").press("End");
  await page.locator("#grade-frame").press("Home");
  await page.locator("#grade-open").click();
  const editor = page.locator("#grade-dialog");
  await page.locator("#grade-seek").press("ArrowRight");
  await waitFor(() => page.locator("#post-source-video").evaluate(v => v.currentTime > 0 && !v.seeking));
  assert.equal(await editor.locator("#grade-presets button").count(), 12);
  await editor.getByRole("button", { name: "Teal & gold" }).click();
  await page.locator("#grade-compare").check();
  await page.locator("#grade-split").press("ArrowLeft");
  await editor.getByRole("radio", { name: "Color", exact: true }).check();
  await page.locator("#grade-vibrance-range").press("ArrowRight");
  await page.locator("#grade-name").filter({ hasText: "Custom" }).waitFor();
  if (process.env.STUDIO_QA_ARTIFACTS) await editor.screenshot({
    path: join(process.env.STUDIO_QA_ARTIFACTS, "color-suite.png"), animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await editor.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight));
  await editor.getByRole("radio", { name: "Toning" }).check();
  await page.locator("#grade-vignette-range").press("ArrowRight");
  if (process.env.STUDIO_QA_ARTIFACTS) await editor.screenshot({
    path: join(process.env.STUDIO_QA_ARTIFACTS, "color-suite-mobile.png"), animations: "disabled",
  });
  await page.setViewportSize({ width: 1800, height: 1050 });
  await page.locator("#grade-apply").click();
  await page.locator("#grade-open").click();
  await page.locator("#grade-reset").click();
  await editor.getByRole("button", { name: "Cancel" }).click();
  const graded = await submit();
  assert.equal(JSON.parse(mock.jobs.get(graded).graph.video_effects.inputs.color_grade).vibrance, 0.01);
  await approve(graded, false);
  await effect("colorSuite").uncheck();
  await effect("transitions").check();
  const transitions = page.locator('[data-post-effect="transitions"]');
  const mode = (edge, value) => transitions.locator(`[name="post-${edge}"][value="${value}"]`);
  assert.ok(await mode("start", "black").isChecked());
  assert.equal(await page.isVisible("#post-startBlur"), false);
  await mode("start", "off").check();
  await mode("end", "off").check();
  assert.ok(await page.isDisabled("#generate"));
  await mode("start", "both").check();
  await mode("end", "blur").check();
  await page.fill('[data-setting="post.startSeconds"][type=number]', "1.5");
  await page.locator("#post-endBlur").press("ArrowLeft");
  assert.equal(await page.isVisible("#post-endBlack"), false);
  if (process.env.STUDIO_QA_ARTIFACTS) await transitions.screenshot({
    path: join(process.env.STUDIO_QA_ARTIFACTS, "post-transitions.png"), animations: "disabled",
  });
  const fade = await submit();
  assert.deepEqual(mock.jobs.get(fade).graph.transitions.inputs, {
    video: ["source", 0], deflicker: 0, fps: 0, shutter: 0, grain: 0, seed: 0,
    start_seconds: 1.5, start_black: 100, start_blur: 60, end_seconds: 1, end_blur: 59,
  });
  await approve(fade, false);
  await effect("transitions").uncheck();
  assert.equal(await postFinish.isVisible(), false);
  await media("Image").check();
  assert.equal(await effect("finish").isChecked(), true);
  await postFinish.waitFor({ state: "visible" });
  assert.equal(await finishWarmth.inputValue(), "17");
  await media("Video").check();
  await effect("upscale").check();
  await openEffect("upscale");
  const dimensions = await page.locator("#post-source-video").evaluate((video) => `${video.videoWidth} × ${video.videoHeight} →`);
  assert.ok((await page.locator("#post-output-size").textContent()).startsWith(dimensions));
  await effect("enhanceAudio").check();
  if (process.env.STUDIO_QA_ARTIFACTS) await page.locator('[data-post-effect="enhanceAudio"]').screenshot({
    path: join(process.env.STUDIO_QA_ARTIFACTS, "post-enhance-audio.png"), animations: "disabled",
  });
  await page.locator("#post-audioLevel").press("Home");
  assert.equal(await page.isDisabled('[data-setting="post.audioDescription"]'), true);
  const videoUpscale = await submit();
  assert.equal(mock.jobs.get(videoUpscale).graph.enhance_audio.inputs.level, 0);
  assert.deepEqual(mock.jobs.get(videoUpscale).graph.components.inputs.video, ["enhance_audio", 0]);
  await effect("enhanceAudio").uncheck();
  assert.equal(mock.jobs.get(videoUpscale).graph.upscale_size.inputs["values.c"], 1.5);
  assert.equal(mock.jobs.get(videoUpscale).graph.upscale.inputs.seed, upscaleSeed);
  assert.equal(mock.jobs.get(videoUpscale).graph.processed.class_type, "CreateVideo");
  const engine = page.getByRole("group", { name: "Video upscaler", exact: true });
  const rtx = engine.getByRole("radio", { name: "NVIDIA RTX VSR" });
  const seedvr = engine.getByRole("radio", { name: "SeedVR2" });
  const quality = page.getByRole("group", { name: "RTX quality" });
  assert.equal(await seedvr.isChecked(), true);
  await rtx.check();
  assert.equal(await page.locator("#post-seedvr-options").isVisible(), false);
  assert.equal(await page.locator('[data-setting="post.videoBatch"]').isDisabled(), true);
  assert.equal(await page.locator("#post-seed-row").isVisible(), false);
  assert.equal(await quality.getByRole("radio", { name: "High" }).isChecked(), true);
  await quality.getByRole("radio", { name: "Medium" }).check();
  if (process.env.STUDIO_QA_ARTIFACTS) await page.locator('[data-post-effect="upscale"]').screenshot({
    path: join(process.env.STUDIO_QA_ARTIFACTS, "post-rtx.png"), animations: "disabled",
  });
  await seedvr.check();
  assert.equal(await quality.isVisible(), false);
  assert.equal(await page.locator("#post-seedvr-options").isVisible(), true);
  await rtx.check();
  for (const key of ["deflicker", "interpolation", "motionBlur", "filmGrain"]) await effect(key).check();
  const rates = page.getByRole("group", { name: "Output frame rate" });
  assert.ok(await rates.getByRole("radio", { name: "48 fps" }).isChecked());
  await rates.getByRole("radio", { name: "60 fps" }).check();
  assert.equal(await page.locator("#post-seed-row").isVisible(), true);
  await effect("downgrade").check();
  assert.equal(await page.locator("#post-seed-row").isVisible(), true);
  await openEffect("downgrade");
  await page.locator("#post-look").selectOption("Old phone");
  assert.equal(await page.locator('[data-setting="post.blur"][type="number"]').inputValue(), "50");
  const videoLow = await submit();
  assert.equal(mock.jobs.get(videoLow).graph.upscale.class_type, "RTXVideoSuperResolution");
  assert.deepEqual(mock.jobs.get(videoLow).graph.upscale.inputs, {
    images: ["components", 0], resize_type: "scale by multiplier", "resize_type.scale": 1.5, quality: "MEDIUM", strength: 1, image_encoding: "8-bit RGB",
  });
  assert.equal(mock.jobs.get(videoLow).graph.processed.class_type, "ArcshiftLowQualityVideo");
  assert.equal(mock.jobs.get(videoLow).graph.processed.inputs.motion_smearing, 25);
  assert.equal(mock.jobs.get(videoLow).graph.processed.inputs.seed, upscaleSeed);
  const combined = mock.jobs.get(videoLow).graph.video_effects;
  assert.deepEqual(combined.inputs, { video: [jobNode(videoLow, "CreateVideo")[0], 0], deflicker: 60, fps: 60, shutter: 180, grain: 20, seed: upscaleSeed });
  assert.deepEqual(mock.jobs.get(videoLow).graph.processed.inputs.video, ["video_effects", 0]);
  assert.equal(Object.values(mock.jobs.get(videoLow).graph).some((node) => node.class_type === "ArcshiftPhotoFinish"), false);
  mock.jobs.get(videoUpscale).status = "approval";
  await page.locator("#preview-video").waitFor({ state: "visible" });
  assert.equal(await compare.isVisible(), false);
  assert.equal(await comparison.isVisible(), false);
  await waitFor(() => page.locator("#preview-video").evaluate((video) => video.readyState > 0));
  await page.locator("#preview-video").evaluate(async (video) => { await video.play(); });
  await waitFor(() => page.locator("#preview-video").evaluate((video) => video.currentTime > 0.1));
  await page.locator("#preview-video").evaluate((video) => { video.pause(); video.currentTime = 0.5; });
  await page.reload(); await page.locator("#startup-cover").waitFor({ state: "hidden" });
  assert.equal(await media("Video").isChecked(), true);
  assert.equal(await effect("upscale").isChecked(), true);
  assert.equal(await effect("downgrade").isChecked(), true);
  await openEffect("upscale");
  assert.equal(await rtx.isChecked(), true);
  assert.equal(await quality.getByRole("radio", { name: "Medium" }).isChecked(), true);
  assert.equal(await page.locator("#post-scale").inputValue(), "1.5");
  await page.locator("#preview-video").waitFor({ state: "visible" });
  await waitFor(() => page.locator("#post-source-video").evaluate((video) => video.readyState > 0));
  assert.equal(await page.isChecked("#post-replace-original"), false);
  await mockVideoPicker();
  await page.check("#post-replace-original");
  await waitFor(() => page.isEnabled("#post-replace-original"));
  assert.equal(await page.isChecked("#post-replace-original"), true);
  await captureInput("video-enabled");
  const replacement = await submit();
  assert.equal(await page.isChecked("#post-replace-original"), false);
  assert.equal(await page.evaluate(() => window.writtenBytes), undefined);
  await approve(replacement);
  await page.waitForFunction(() => window.closedWriter);
  assert.equal(await page.evaluate(() => window.writtenBytes), clip.length);
  await approve(videoUpscale); await approve(videoLow, false);
  await effect("downgrade").uncheck();
  const rtxOnly = await submit();
  assert.equal(mock.jobs.get(rtxOnly).graph.upscale.class_type, "RTXVideoSuperResolution");
  assert.equal(await postSeed.inputValue(), String(upscaleSeed));
  await approve(rtxOnly);
  await effect("downgrade").check();
  await media("Image").check();
  assert.equal(await engine.isVisible(), false);
  assert.equal(await quality.isVisible(), false);
  assert.equal(await page.locator("#post-seedvr-options").isVisible(), true);
  assert.equal(await effect("colors").isEnabled(), true);
  assert.equal(await effect("finish").isChecked(), true, "Returning to the image restores Photo Finish");
  await effect("finish").uncheck();
  await effect("upscale").uncheck();
  const imageLowSource = await page.locator("#post-source-info").textContent(); assert.match(imageLowSource, /321 × 481/);
  await openEffect("downgrade");
  assert.equal(await page.locator('[data-setting="post.motion_smearing"][type="number"]').isVisible(), false);
  const imageLow = await submit(); assert.equal(mock.jobs.get(imageLow).graph.processed.class_type, "ArcshiftLowQualityImage"); await approve(imageLow);
  await switchTo("Image 2 Image"); await page.locator("#inspector-tab-settings").click();
  assert.equal(await page.getByRole("tab", { name: "Character", exact: true }).count(), 0);
  await switchTo("Image Generation"); assert.equal(await page.locator("#prompt").isVisible(), true);
  await switchTo("Post Processing");
  assert.equal(await effect("downgrade").isChecked(), true);
  await effect("colors").check();
  const preview = await submit(); mock.jobs.get(preview).status = "approval";
  await page.locator("#accept").waitFor({ state: "visible" });
  assert.equal(await page.locator("#preview-image").isVisible(), true);
  await comparison.waitFor();
  assert.equal(await compare.isChecked(), true);
  const original = comparison.locator(".comparison-before");
  assert.equal(new URL(await original.getAttribute("src"), page.url()).searchParams.get("filename"), imageName);
  assert.equal(await original.evaluate((image) => image.naturalWidth), 321);
  assert.equal(await page.locator("#preview-image").evaluate((image) => image.naturalWidth), 642);
  await compare.uncheck();
  await comparison.waitFor({ state: "hidden" });
  await compare.check();
  const split = comparison.getByRole("slider", { name: "Reveal original image" });
  await split.press("ArrowRight");
  assert.equal(await split.inputValue(), "51");
  await page.locator("#preview-image").press("Enter");
  const viewerComparison = page.locator("#viewer-comparison");
  await viewerComparison.waitFor();
  assert.equal(await viewerComparison.locator(".comparison-before").getAttribute("src"), await original.getAttribute("src"));
  assert.equal(await viewerComparison.getByRole("slider", { name: "Reveal original image" }).inputValue(), "51");
  await page.getByRole("button", { name: "Close image", exact: true }).click();
  await approve(preview);
  await waitFor(async () => await page.locator("#preview-badge").textContent() === "SAVED");
  await comparison.waitFor();
  await page.locator("#post-file").setInputFiles({ name: "next.png", mimeType: "image/png", buffer: makePng(640, 480) });
  await waitFor(async () => (await page.locator("#post-source-info").textContent()).includes("next.png"));
  assert.equal(new URL(await original.getAttribute("src"), page.url()).searchParams.get("filename"), imageName);
  if (process.env.STUDIO_QA_ARTIFACTS) { await page.evaluate(() => scrollTo(0, 0)); await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, "post-processing-desktop.png"), fullPage: true }); }
  for (const width of [1920, 1440, 1250, 1249, 1100, 1000, 851, 850, 650, 390, 300]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `No overflow at ${width}px`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  if (process.env.STUDIO_QA_ARTIFACTS) await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, "post-processing-mobile.png"), fullPage: true });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.route(/\/api\/image\?.*approved\.png/, (route) => route.fulfill({ contentType: "image/png", body: makePng(512, 512) }));
  for (const [ext, type] of [["png", "image/png"], ["jpg", "image/jpeg"], ["webp", "image/webp"]]) {
    await page.evaluate(async ({ ext, type }) => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 300, height: 240 });
      const sourceImage = document.querySelector("#post-source-image");
      await sourceImage.decode();
      canvas.getContext("2d").drawImage(sourceImage, 0, 0, 300, 240);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, type));
      const file = new File([blob], "landscape." + ext, { type });
      window.saved = null;
      window.original = window.attached = file;
      window.showOpenFilePicker = async () => [{
        name: file.name, requestPermission: async () => "granted", getFile: async () => window.original,
        createWritable: async () => ({ write: async (blob) => { window.saved = blob; }, close: async () => {} }),
      }];
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);
      document.querySelector("#post-source-drop").dispatchEvent(new DragEvent("drop", { dataTransfer }));
    }, { ext, type });
    await page.locator("#post-source-name").filter({ hasText: "landscape." + ext }).waitFor();
    assert.equal(await page.isChecked("#post-replace-original"), false);
    if (ext === "png") {
      await captureInput("image-default");
      await page.check("#post-replace-original");
      await waitFor(() => page.isEnabled("#post-replace-original"));
      await approve(await submit(), false);
      assert.equal(await page.evaluate(() => window.saved), null);
      await page.check("#post-replace-original");
      await waitFor(() => page.isEnabled("#post-replace-original"));
      const stale = await submit();
      await page.evaluate(() => {
        const file = window.original;
        window.original = new File([new Uint8Array(file.size)], file.name, { lastModified: file.lastModified });
      });
      await approve(stale);
      await page.locator("#result-error").filter({ hasText: "modified while processing" }).waitFor();
      assert.equal(await page.evaluate(() => window.saved), null);
      await page.evaluate(() => { window.original = window.attached; });
    }
    await page.check("#post-replace-original");
    await waitFor(() => page.isEnabled("#post-replace-original"));
    await page.check("#queue-auto-approve");
    const imageJob = await submit();
    await page.uncheck("#queue-auto-approve");
    assert.equal(await page.isChecked("#post-replace-original"), false);
    assert.equal(await page.evaluate(() => window.saved), null);
    await approve(imageJob);
    await page.locator("#post-replace-result").waitFor();
    assert.equal(await page.evaluate(() => window.saved.type), type);
    assert.equal(await page.textContent("#post-source-details"), "512 × 512");
  }
  await media("Video").check();
  await effect("upscale").check();
  await openEffect("upscale");
  await rtx.check();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await quality.evaluate((group) => group.scrollWidth <= group.clientWidth), `RTX controls fit at ${width}px`);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  mock.setNodeError("RTXVideoSuperResolution", 404);
  await page.reload(); await page.locator("#startup-cover").waitFor({ state: "hidden" });
  await openEffect("upscale");
  await page.locator("#post-upscaler-hint").filter({ hasText: "ComfyUI Manager" }).waitFor();
  assert.ok(await page.isDisabled("#generate"));
  await seedvr.check();
  await page.locator("#generate:enabled").waitFor();
  mock.setNodeError("RTXVideoSuperResolution", null);
  mock.missingNodes.add("SeedVR2VideoUpscaler");
  await page.reload(); await page.locator("#startup-cover").waitFor({ state: "hidden" });
  await openEffect("upscale");
  await rtx.check();
  await page.locator("#generate:enabled").waitFor();
  assert.equal(await page.locator("#post-node-notice").isVisible(), false);
  await media("Image").check();
  await modelEngine.check();
  await page.locator("#generate:enabled").waitFor();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.locator("#post-model-options").evaluate((group) => group.scrollWidth <= group.clientWidth));
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  mock.missingNodes.delete("SeedVR2VideoUpscaler");
  mock.missingNodes.add("UpscaleModelLoader");
  await page.reload(); await page.locator("#startup-cover").waitFor({ state: "hidden" });
  await openEffect("upscale");
  assert.match(await page.locator("#post-model-hint").textContent(), /Add a model/);
  assert.ok(await page.isDisabled("#generate"));
  mock.missingNodes.delete("UpscaleModelLoader");
  await page.route("**/api/bootstrap?*", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.catalog.upscaleModels = ["4x-UltraSharpV2.pth"];
    await route.fulfill({ response, json: data });
  }, { times: 1 });
  const refreshModels = page.locator("#post-model-refresh");
  await refreshModels.click();
  await page.locator("#post-model-hint").filter({ hasText: "unavailable" }).waitFor();
  assert.ok(await page.isDisabled("#generate"));
  assert.ok(await preset("Realistic").isDisabled());
  await preset("Sharp").check();
  await page.locator("#generate:enabled").waitFor();
  await refreshModels.click();
  await page.locator("#post-model-presets input:enabled").nth(2).waitFor({ state: "attached" });
  assert.ok(await preset("Sharp").isChecked());
  await imageEngine.getByRole("radio", { name: "SeedVR2" }).check();
  await page.locator("#generate:enabled").waitFor();
  assert.deepEqual(failures, []);
  console.log("Post Processing browser checks passed: image and video effect stacks, shared Photo Finish presets, seed reuse, media switching, image comparison, approval/save/discard, persistence and layout.");
} finally {
  await browser?.close(); app.close(); app.closeAllConnections();
  for (const socket of mock.sockets) socket.destroy(); mock.server.close(); mock.server.closeAllConnections();
  const temporary = await realpath(presetDirectory);
  assert.equal(dirname(temporary), await realpath(tmpdir()));
  await rm(temporary, { recursive: true, force: true });
}
