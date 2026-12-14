import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { join } from "node:path";
import { CHARACTER_SWAP_MODELS } from "../character-swap.mjs";
import { QWEN_EDIT_DEFAULTS } from "../qwen-image-edit.mjs";
import { createApp } from "../server.mjs";
import { CATALOG, createImageLibraryFixture, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const fixture = await createImageLibraryFixture();
const presetsFile = join(fixture.directory, "presets.json");
const openedFolders = [];
const mock = createMockComfy({ pruna: {
  models: [CHARACTER_SWAP_MODELS.model], textEncoders: [CHARACTER_SWAP_MODELS.textEncoder],
  vaes: [CHARACTER_SWAP_MODELS.vae], loras: [CHARACTER_SWAP_MODELS.lora],
} });
mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
const app = createApp({
  comfyUrl: `http://127.0.0.1:${mock.server.address().port}`, presetsFile, ...fixture.options,
  characterProfilesFile: join(fixture.directory, "characters.json"), characterSwapDirectory: join(fixture.directory, "character-swap"),
  resolveStoragePaths: async () => null, downloadModels: true,
  releaseFetch: async () => Response.json([]),
  openLibraryFolder: async (folder) => { openedFolders.push(folder); },
}); app.listen(0, "127.0.0.1"); await once(app, "listening");
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge" });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  const failures = [];
  page.on("pageerror", (error) => failures.push(error.message));
  const origin = `http://127.0.0.1:${app.address().port}`;
  const libraryImages = async () => (await (await page.request.get(origin + "/api/pasted-images")).json()).images;
  const readState = async () => {
    const response = await page.request.get(origin + "/api/workspace/state");
    assert.equal(response.status(), 200, await response.text());
    return response.json();
  };
  const readPresets = async () => {
    const response = await page.request.get(origin + "/api/presets");
    assert.equal(response.status(), 200, await response.text());
    return response.json();
  };
  const waitFor = async (condition) => { for (let i = 0; i < 100; i++) { if (await condition()) return; await new Promise((resolve) => setTimeout(resolve, 100)); } throw new Error("Browser check timed out."); };
  const ready = async (targetPage = page) => {
    await targetPage.locator("#generation-form:not([inert])").waitFor();
    await targetPage.locator("#startup-cover").waitFor({ state: "hidden" });
  };
  const switchTo = async (name) => {
    await page.getByRole("link", { name, exact: true }).click();
    await waitFor(async () => await page.locator("#workspace-title").textContent() === name && !await page.locator("#generation-form").evaluate((form) => form.inert));
  };
  const openInspector = (section, targetPage = page) => targetPage.locator(`#inspector-tab-${section}`).click();
  const clipboardPng = makePng(320, 480).toString("base64");
  const copyImage = (base64 = clipboardPng) => page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
    const image = new Blob([bytes], { type: "image/png" });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
  }, base64);
  const paste = () => page.evaluate((base64) => {
    const clipboard = new DataTransfer();
    clipboard.items.add(new File([Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))], "pasted.png", { type: "image/png" }));
    document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  }, clipboardPng);
  const submit = async () => {
    const response = page.waitForResponse((response) => response.url().endsWith("/api/generate") && response.request().method() === "POST");
    await page.locator("#generate").click(); const result = await response;
    assert.equal(result.status(), 200, await result.text());
    assert.equal(result.request().postDataJSON().characterEnabled, false);
    return (await result.json()).id;
  };
  const content = {
    ignore_character_appearance: true, ignore_character_clothing: true, ignore_character_pose: true, ignore_background: true,
    appearance_override: "Blue eyes", clothing_override: "A blue coat", pose_override: "Standing", background_override: "A garden",
    character_trigger: "xaster", character_info: "Aster, short black hair", nsfw_level: 75,
    identity_mode: "model_integrates", output_style: "hybrid", prompt_detail: "precise_reconstruction", additional_instructions: "Soft lighting",
  };
  const legacyCharacter = { ...content, model: "other-vision-model", server_url: "http://127.0.0.1:1235" };
  const legacyLora = { name: "Legacy LoRA", loras: [{ name: "KREA/example.safetensors", enabled: true, strength: 0.6, strengthClip: null }] };
  const legacyEnhance = { id: "custom:legacy enhance", name: "Legacy Enhance", text: "Describe light." };
  const seededPresets = await page.request.post(origin + "/api/presets", { data: {
    action: "import", presets: {
      character: [
        { name: "Aster", character: { ...content, model: "must-not-apply", api_token: "must-not-apply" } },
        { name: "Invalid", character: { nsfw_level: 200 } },
      ],
      i2i: [legacyLora], enhance: [legacyEnhance],
    },
  } });
  assert.equal(seededPresets.status(), 200, await seededPresets.text());
  const seededSettings = await page.request.post(origin + "/api/workspace/state", { data: {
    values: { "workflow-studio.i2i.settings": { characterEnabled: true, character: legacyCharacter } },
  } });
  assert.equal(seededSettings.status(), 200, await seededSettings.text());
  await page.goto(origin + "/#image-2-image"); await ready();
  assert.equal(await page.locator("#workspace-title").textContent(), "Image 2 Image");
  const imported = await readPresets();
  assert.deepEqual(imported.character, [{ name: "Aster", character: content }]);
  assert.deepEqual(imported.i2i, [legacyLora]);
  assert.deepEqual(imported.enhance, [legacyEnhance]);
  assert.equal(await page.locator("#generate").isDisabled(), true);
  assert.equal(await page.getByRole("tab", { name: "Character", exact: true }).count(), 0);
  assert.equal(await page.locator("#inspector-tab-input").isVisible(), false);
  const tiles = page.locator("#i2i-grid").getByRole("button", { name: /^Use / });
  const library = page.locator("#compose-workspace .i2i-library");
  const gridSwitch = library.getByRole("switch", { name: "Use image library", exact: true });
  const sourceHeading = library.getByRole("heading", { name: "Source image", exact: true });
  assert.equal(await gridSwitch.isChecked(), false);
  assert.equal(await sourceHeading.isVisible(), true);
  assert.equal(await page.locator("#i2i-grid-body").isVisible(), false);
  await gridSwitch.check();
  await waitFor(async () => await tiles.count() === 2);
  assert.ok(await library.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const column = element.closest(".compose-panel");
    const content = column.getBoundingClientRect();
    const prompt = column.querySelector(".prompt-section").getBoundingClientRect();
    return bounds.width > 0 && bounds.left >= content.left && bounds.right <= content.right && bounds.top >= prompt.bottom - 1;
  }), "The image library fits below the prompt in the left column");
  const columns = () => page.locator("#i2i-grid").evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").length);
  const slider = library.getByRole("slider", { name: "Thumbnail size" });
  assert.equal(await columns(), 3);
  assert.equal(await slider.inputValue(), "3");
  await slider.press("ArrowRight");
  assert.equal(await slider.inputValue(), "4");
  assert.equal(await slider.getAttribute("aria-valuetext"), "4 columns");
  assert.equal(await columns(), 4);
  assert.equal(await library.getByRole("searchbox").count(), 0);
  await waitFor(() => tiles.first().locator("img").evaluate((image) => image.naturalWidth === 40));
  assert.equal(await sourceHeading.isVisible(), false);
  const switchPosition = () => gridSwitch.evaluate((input) => {
    const control = input.closest(".switch").getBoundingClientRect();
    const library = input.closest(".i2i-library").getBoundingClientRect();
    return { x: control.x - library.x, y: control.y - library.y };
  });
  const beforeToggle = await switchPosition();
  await gridSwitch.uncheck();
  assert.deepEqual(await switchPosition(), beforeToggle);
  assert.equal(await page.locator("#i2i-direct").isVisible(), true);
  assert.equal(await sourceHeading.isVisible(), true);
  await gridSwitch.check();
  assert.deepEqual(await switchPosition(), beforeToggle);
  await page.locator("#i2i-folder").selectOption(""); assert.equal(await tiles.count(), 1);
  await page.locator("#i2i-folder").selectOption("Scenes"); assert.equal(await tiles.count(), 1);
  const openFolder = library.getByRole("button", { name: "Open library folder" });
  await openFolder.click();
  await waitFor(() => openedFolders.length === 1);
  assert.equal(openedFolders[0], join(fixture.options.imageLibraryDirectory, "Scenes"));
  await page.locator("#i2i-folder").selectOption("*");
  await page.getByRole("button", { name: "Use portrait.png", exact: true }).click();
  assert.equal(await page.locator("#prompt").evaluate((prompt) => prompt.validity.valueMissing), true);
  await page.locator("#generate").click();
  assert.equal(mock.jobs.size, 0);

  await waitFor(async () => (await readState())["workflow-studio.i2i.libraryView"]?.columns === 4);
  await page.reload(); await ready();
  assert.equal(await slider.inputValue(), "4");
  assert.equal(await columns(), 4);
  await openInspector("loras");
  await page.locator("#save-lora-preset").click();
  assert.equal(await page.locator("#save-preset-title").textContent(), "Save LoRA preset");
  const rejectPresetSave = (route) => route.request().method() === "POST"
    ? route.fulfill({ status: 500, json: { error: "Test: preset write failed" } }) : route.continue();
  await page.route("**/api/presets", rejectPresetSave);
  await page.locator("#lora-preset-name").fill("Unsaved"); await page.locator("#confirm-save-lora-preset").click();
  await page.locator("#save-preset-error").waitFor({ state: "visible" });
  assert.deepEqual((await readPresets()).i2i, [legacyLora]);
  await page.unroute("**/api/presets", rejectPresetSave);
  await page.locator("#lora-preset-name").fill("LoRA test"); await page.locator("#confirm-save-lora-preset").click();
  await page.locator("#save-preset-dialog").waitFor({ state: "hidden" });
  assert.deepEqual((await readPresets()).i2i.map(({ name }) => name), ["Legacy LoRA", "LoRA test"]);
  const fresh = await browser.newPage();
  try {
    await fresh.goto(origin + "/#image-2-image"); await ready(fresh);
    assert.equal(await fresh.getByRole("tab", { name: "Character", exact: true }).count(), 0);
    assert.equal(await fresh.getByRole("slider", { name: "Thumbnail size" }).inputValue(), "4");
    await openInspector("loras", fresh);
    assert.deepEqual(await fresh.locator("#lora-preset option").allTextContents(), ["Custom", "Legacy LoRA", "LoRA test"]);
  } finally {
    await fresh.close();
  }
  await page.locator("#delete-lora-preset").click(); await page.locator('#delete-preset-form [type="submit"]').click();
  await page.locator("#delete-preset-dialog").waitFor({ state: "hidden" });
  assert.deepEqual((await readPresets()).i2i, [legacyLora]);
  await page.reload(); await ready();
  assert.deepEqual((await readPresets()).character, imported.character);
  await page.getByRole("button", { name: "Use portrait.png", exact: true }).click();
  await page.locator("#prompt").fill("A sunlit garden");
  const first = await submit();
  assert.equal(mock.jobs.get(first).graph["51"], undefined);
  assert.equal(mock.jobs.get(first).graph["6"].inputs.text, "A sunlit garden");
  const savedProfile = (await readState())["workflow-studio.i2i.settings"];
  assert.equal(savedProfile.characterEnabled, true);
  for (const [key, value] of Object.entries(legacyCharacter)) assert.equal(savedProfile.character[key], value, `Preserved character setting ${key}`);
  assert.equal(mock.jobs.get(first).graph.source.class_type, "LoadImage");
  assert.equal(mock.jobs.get(first).graph.source.inputs.image, "pasted/portrait.png");
  await page.getByRole("button", { name: "Use Scenes/landscape.png", exact: true }).click();
  await openInspector("settings");
  await page.getByRole("spinbutton", { name: "Image 2 Image denoise value", exact: true }).fill("0.42");
  const second = await submit();
  assert.equal(mock.jobs.get(first).graph["2"].inputs.denoise, 0.73);
  assert.equal(mock.jobs.get(second).graph["2"].inputs.denoise, 0.42);
  assert.equal(mock.jobs.get(second).graph.source.inputs.image, "pasted/Scenes/landscape.png");
  mock.jobs.get(first).status = "approval";
  await page.locator("#accept").waitFor({ state: "visible" }); await page.locator("#accept").click();
  await waitFor(() => mock.jobs.get(first).status === "saved");
  await page.locator(`#queue-${second} .queue-cancel`).click(); await waitFor(() => mock.jobs.get(second).status === "discarded");

  await gridSwitch.uncheck();
  await page.locator("#prompt").fill("A watercolor garden");
  await page.locator("#i2i-file").setInputFiles({ name: "input.png", mimeType: "application/octet-stream", buffer: makePng(321, 481) });
  await waitFor(() => page.locator("#generate").isEnabled());
  await paste();
  await waitFor(async () => await page.locator("#i2i-source-name").textContent() === "320 × 480" && await page.locator("#generate").isEnabled());
  const direct = await submit();
  assert.equal(mock.jobs.get(direct).graph.source.class_type, "LoadImage");
  assert.equal(mock.jobs.get(direct).graph["51"], undefined);
  assert.equal((await libraryImages()).length, 2);
  await waitFor(async () => (await readState())["workflow-studio.i2i.settings"]?.prompt === "A watercolor garden");
  const savedSource = await page.request.get(origin + "/api/workspace/drafts/i2i-source");
  assert.equal(savedSource.status(), 200);
  await page.reload(); await ready();
  assert.equal(await page.locator("#i2i-thumbnail").isVisible(), true);
  assert.equal(await page.locator("#prompt").inputValue(), "A watercolor garden");
  await switchTo("Image Generation");
  assert.equal(await page.locator("#i2i-direct").isVisible(), false);
  await openInspector("advanced");
  assert.equal(await page.getByRole("spinbutton", { name: "Denoise value", exact: true }).inputValue(), "1");
  await switchTo("Image Edit");
  assert.equal(await page.locator("#compose-workspace #source-pick").isVisible(), true);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const editPaste = page.getByRole("button", { name: "Paste source image", exact: true });
  await copyImage();
  await editPaste.click();
  await page.locator('#source-pick[aria-busy="false"] #source-thumbnail').waitFor();
  assert.match(await page.locator("#processing-dimensions").textContent(), /^320 × 480/);

  await page.locator("#workflow-select").selectOption("h3-image");
  await page.waitForURL("**/#image-edit-h3");
  const h3Source = page.locator("#pruna-source-slot");
  await h3Source.getByRole("button", { name: "Replace image to edit", exact: true }).waitFor();
  await copyImage(makePng(608, 384).toString("base64"));
  await editPaste.click();
  await waitFor(() => h3Source.locator("img").evaluate((image) => image.naturalWidth === 608));

  const qwenAlternative = "Qwen/qwen-image-2.1-step90000-INT8-ConvRot-comfy.safetensors";
  const qwenDefaultIndex = CATALOG.models.indexOf(QWEN_EDIT_DEFAULTS.model);
  assert.ok(qwenDefaultIndex >= 0);
  CATALOG.models.splice(qwenDefaultIndex, 1);
  await page.locator("#workflow-select").selectOption("qwen-image-2.1");
  await page.waitForURL("**/#image-edit-qwen");
  const qwenCover = page.locator("#workspace-model-cover");
  await qwenCover.getByRole("button", { name: "Set up models", exact: true }).click();
  const qwenRecovery = page.locator("#workspace-model-recovery");
  const qwenCheckModels = qwenRecovery.getByRole("button", { name: "Check again", exact: true });
  await qwenCheckModels.click();
  await qwenRecovery.getByText("Some files are still needed for this workflow.").waitFor();
  CATALOG.models.push(qwenAlternative);
  await qwenCheckModels.click();
  await qwenRecovery.waitFor({ state: "hidden" });
  await qwenCover.waitFor({ state: "hidden" });
  await openInspector("advanced");
  assert.equal(await page.locator("#model").inputValue(), qwenAlternative);
  await page.locator("#app-settings-open").click();
  await page.locator("#app-settings-tab-models").click();
  const modelSettings = page.locator("#app-settings-models");
  await modelSettings.getByRole("radio", { name: "Image Edit" }).check();
  const recommended = modelSettings.getByRole("checkbox", { name: "Select Qwen Image 2.1 (INT8 ConvRot)" });
  await recommended.waitFor();
  assert.equal(await recommended.isChecked(), false);
  await recommended.check();
  assert.equal(await modelSettings.getByRole("button", { name: "Download selected" }).isEnabled(), true);
  await page.keyboard.press("Escape");
  await page.locator("#app-settings-dialog").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#model").inputValue(), qwenAlternative);
  const qwenSource = page.locator("#qwen-source-slot");
  const qwenReferences = page.locator("#qwen-reference-slots");
  await qwenSource.getByRole("button", { name: "Replace image to edit", exact: true }).waitFor();
  await qwenReferences.getByRole("button", { name: "Add <image2>", exact: true }).waitFor();
  const makeReference = (width) => ({ name: `ref-${width}.png`, mimeType: "image/png", buffer: makePng(width, 64) });
  await qwenReferences.locator("input").first().setInputFiles(Array.from({ length: 10 }, (_, index) => makeReference(64 + index)));
  await page.getByText("You can add up to 9 more reference images.").waitFor();
  await qwenReferences.locator("input").first().setInputFiles([makeReference(64), makeReference(96)]);
  await qwenReferences.getByRole("button", { name: "Replace <image3>", exact: true }).waitFor();
  assert.equal(await page.locator("#qwen-reference-count").textContent(), "2 / 9");
  await page.locator("#workflow-select").selectOption("h3-image");
  await page.waitForURL("**/#image-edit-h3"); await ready();
  assert.equal(await page.locator("#pruna-reference-count").textContent(), "0 / 15");
  CATALOG.models.push(QWEN_EDIT_DEFAULTS.model);
  await page.locator("#workflow-select").selectOption("qwen-image-2.1");
  await page.waitForURL("**/#image-edit-qwen"); await ready();
  await page.reload(); await ready();
  await qwenReferences.getByRole("button", { name: "Replace <image3>", exact: true }).waitFor();
  assert.equal(await page.locator("#steps").inputValue(), "25");
  assert.equal(await page.locator("#qwen-processing-size").inputValue(), "1");
  assert.equal(await page.locator("#sampler").inputValue(), "euler");
  assert.equal(await page.locator("#scheduler").inputValue(), "simple");
  await page.locator("#sampler").selectOption("heun");
  await page.locator("#scheduler").selectOption("normal");
  await page.getByRole("checkbox", { name: "Enable Photo Finish" }).check();
  await openInspector("advanced");
  assert.equal(await page.locator("#model").inputValue(), qwenAlternative);
  await page.locator("#model option").filter({ hasText: QWEN_EDIT_DEFAULTS.model }).waitFor({ state: "attached" });
  assert.equal(await page.getByLabel("Negative prompt", { exact: true }).isDisabled(), true);
  await page.getByLabel("CFG", { exact: true }).fill("2");
  await page.getByLabel("Negative prompt", { exact: true }).fill("low contrast");
  await page.getByLabel("Cache device", { exact: true }).selectOption("cpu");
  await page.getByLabel("Cache precision", { exact: true }).selectOption("int8");
  await openInspector("loras");
  await page.locator("#add-lora").click();
  await page.locator("#lora-options button").filter({ hasText: "KREA/studio-portrait.safetensors" }).click();
  await openInspector("enhance");
  await page.route("**/api/enhance/models?*", (route) => route.fulfill({ json: { models: ["qwen-test-lm"] } }));
  await page.getByRole("checkbox", { name: "Enhance image prompt" }).check();
  await page.locator("#image-enhance-model").selectOption("qwen-test-lm");
  await openInspector("mask");
  await page.getByRole("checkbox", { name: "Enable mask" }).check();
  await page.locator("#mask-auto").uncheck();
  await page.locator("#mask-edit").click();
  await page.locator("#mask-canvas").click({ position: { x: 50, y: 50 } });
  await page.locator("#mask-use").click();
  await page.locator("#prompt").fill("Use the colors in <image2> and the texture in <image3>.");
  const qwenResponse = page.waitForResponse((response) => response.url().endsWith("/api/generate") && response.request().method() === "POST");
  await page.locator("#generate").click();
  const qwenResult = await qwenResponse;
  assert.equal(qwenResult.status(), 200, await qwenResult.text());
  const { panel: editPanel, source, references, mask } = qwenResult.request().postDataJSON();
  assert.equal(editPanel, "qwen");
  assert.deepEqual([source, ...references].map((name) => mock.uploads.get(name).readUInt32BE(16)), [608, 64, 96]);
  assert.equal(mock.uploads.get(mask).readUInt32BE(16), 608);
  const qwenJob = await qwenResult.json();
  assert.equal(qwenJob.workspaceId, "qwen-edit");
  const qwenNodes = Object.values(mock.jobs.get(qwenJob.id).graph);
  assert.equal(qwenNodes.find(({ class_type }) => class_type === "UNETLoader").inputs.unet_name, qwenAlternative);
  const qwenSampler = qwenNodes.find(({ class_type }) => class_type === "KSampler").inputs;
  assert.deepEqual([qwenSampler.sampler_name, qwenSampler.scheduler, qwenSampler.cfg], ["heun", "normal", 2]);
  assert.equal(qwenNodes.find(({ class_type }) => class_type === "TextEncodeQwenImage21").inputs.negative_prompt, "low contrast");
  assert.equal(qwenNodes.find(({ class_type }) => class_type === "QwenImage21Cache").inputs.dtype, "int8");
  assert.equal(qwenNodes.find(({ class_type }) => class_type === "> LMStudio").inputs.model_identifier, "qwen-test-lm");
  assert.equal(qwenNodes.find(({ class_type }) => class_type === "LoraLoader").inputs.lora_name, "KREA/studio-portrait.safetensors");
  assert.ok(qwenNodes.some(({ class_type }) => class_type === "ArcshiftPhotoFinish"));
  assert.ok(qwenNodes.some(({ class_type }) => class_type === "ImageCompositeMasked"));
  await page.locator(`#queue-${qwenJob.id} .queue-cancel`).click();
  await waitFor(() => !mock.jobs.has(qwenJob.id) || mock.jobs.get(qwenJob.id).status === "discarded");

  await switchTo("Image 2 Image");
  await openInspector("settings");
  assert.equal(await page.getByRole("spinbutton", { name: "Image 2 Image denoise value", exact: true }).inputValue(), "0.42");
  await gridSwitch.check();
  await page.locator("#i2i-folder").selectOption("Scenes");
  const pasteButton = page.getByRole("button", { name: "Paste image", exact: true });
  await page.evaluate(() => navigator.clipboard.writeText("Text-only clipboard test."));
  await pasteButton.click();
  const clipboardError = page.locator("#i2i-media-error");
  await clipboardError.waitFor();
  assert.equal(await clipboardError.textContent(), "No image on the clipboard. Copy an image and try again.");
  assert.equal((await libraryImages()).length, 2);
  await copyImage();
  await pasteButton.click();
  await waitFor(async () => (await libraryImages()).length === 3);
  await waitFor(() => page.locator("#generate").isEnabled());
  assert.equal(await page.locator("#i2i-folder").inputValue(), "Scenes");
  const selectedTile = page.locator("#i2i-grid").getByRole("button", { pressed: true });
  const firstPasted = await selectedTile.getAttribute("aria-label");
  assert.match(firstPasted, /^Use Scenes\//);
  await paste();
  await waitFor(async () => (await libraryImages()).length === 4);
  await waitFor(() => page.locator("#generate").isEnabled());
  assert.equal(await page.locator("#i2i-folder").inputValue(), "Scenes");
  assert.equal((await libraryImages()).filter((image) => image.startsWith("pasted/Scenes/")).length, 3);
  assert.notEqual(await selectedTile.getAttribute("aria-label"), firstPasted);
  await page.locator("#i2i-folder").selectOption("*");
  await pasteButton.click();
  await waitFor(async () => (await libraryImages()).length === 5);
  await waitFor(() => page.locator("#generate").isEnabled());
  assert.equal(await page.locator("#i2i-folder").inputValue(), "*");
  assert.match(await selectedTile.getAttribute("aria-label"), /^Use [^/]+\.png$/);
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.evaluate(() => scrollTo(0, 0));
  if (process.env.STUDIO_QA_ARTIFACTS) await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, "image-2-image-desktop.png"), fullPage: true });
  for (const width of [2200, 1920, 1662, 1600, 1550, 1549, 1440, 1280, 1250, 1249, 1100, 851, 850, 650, 390, 300]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `No overflow at ${width}px`);
    if (width >= 1440) {
      const columns = await Promise.all(["#compose-workspace", "#workflow-inspector", "#preview-workspace", "#queue-panel"]
        .map((selector) => page.locator(`.studio-grid > ${selector}`).boundingBox()));
      assert.ok(columns.every(Boolean), `Image 2 Image workspaces visible at ${width}px`);
      assert.ok(columns.every((column, index) => !index || column.x >= columns[index - 1].x + columns[index - 1].width - 1),
        `Image 2 Image shows Prompt, Settings, Preview and Queue in order at ${width}px`);
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  if (process.env.STUDIO_QA_ARTIFACTS) await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, "image-2-image-mobile.png"), fullPage: true });
  await page.setViewportSize({ width: 1600, height: 1000 });
  const i2iSelection = await selectedTile.getAttribute("aria-label");
  await switchTo("Character");
  assert.equal(await page.locator("#inspector-tab-settings").getAttribute("aria-selected"), "true");
  assert.equal(await page.locator("#inspector-tab-input").isVisible(), false);
  const remix = page.locator("#character-composition");
  const remixToggle = remix.getByRole("switch", { name: "Use image library", exact: true });
  const primaryPicker = remix.getByRole("button", { name: "Choose primary image", exact: true });
  assert.equal(await remixToggle.isChecked(), false);
  assert.equal(await primaryPicker.isVisible(), true);
  await remixToggle.check();
  assert.equal(await primaryPicker.isVisible(), false);
  await remix.getByRole("button", { name: "Use portrait.png", exact: true }).click();
  const primaryName = remix.locator("[data-character-name]");
  await waitFor(async () => await primaryName.textContent() === "portrait.png");
  assert.equal(await selectedTile.getAttribute("aria-label"), "Use portrait.png");
  assert.equal(await page.locator("#photo-remix-output-size").textContent(), "320 × 480 px");
  await remixToggle.uncheck();
  assert.equal(await primaryPicker.isVisible(), true);
  assert.equal(await primaryName.textContent(), "portrait.png");
  await remixToggle.check();

  await page.getByRole("link", { name: /^Character Swap\b/ }).click();
  await page.waitForURL("**/#character-swap");
  await page.locator("#generation-form:not([inert])").waitFor();
  const swap = page.locator("#swap-composition");
  const swapToggle = swap.getByRole("switch", { name: "Use image library", exact: true });
  const posePicker = swap.getByRole("button", { name: "Choose pose image", exact: true });
  assert.equal(await swapToggle.isChecked(), false);
  assert.equal(await posePicker.isVisible(), true);
  const poseSlot = swap.locator('[data-character-slot="source"]');
  const poseHeight = (await poseSlot.boundingBox()).height;
  await swapToggle.check();
  assert.equal(await posePicker.isVisible(), false);
  assert.ok((await poseSlot.boundingBox()).height > poseHeight, "The gallery uses the space above the references.");
  await swap.getByRole("button", { name: "Use Scenes/landscape.png", exact: true }).click();
  const poseName = swap.locator("[data-character-name]");
  await waitFor(async () => await poseName.textContent() === "landscape.png");
  assert.equal(await selectedTile.getAttribute("aria-label"), "Use Scenes/landscape.png");

  await page.getByRole("link", { name: /^Photo Remix\b/ }).click();
  await page.waitForURL("**/#character");
  await page.locator("#generation-form:not([inert])").waitFor();
  await page.reload(); await ready();
  assert.equal(await primaryName.textContent(), "portrait.png");
  assert.equal(await remixToggle.isChecked(), true);
  assert.equal(await selectedTile.getAttribute("aria-label"), "Use portrait.png");
  await switchTo("Image 2 Image");
  assert.equal(await selectedTile.getAttribute("aria-label"), i2iSelection);
  assert.deepEqual(failures, []);
  console.log("Browser checks passed: preset import, server-backed state across browser profiles, excluded LM Studio settings, sliders, failed writes, library, direct attachment, Qwen edit settings and references, queue snapshots, approval, cancel, persistence, panel isolation and responsive layout.");
} finally {
  await browser?.close(); app.close(); app.closeAllConnections(); for (const socket of mock.sockets) socket.destroy(); mock.server.close(); mock.server.closeAllConnections();
  await fixture.cleanup();
}
