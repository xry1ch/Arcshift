import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { CHARACTER_SWAP_MODELS } from "../character-swap.mjs";
import { VIDEO_REFERENCE_PACK } from "../onboarding-model-sources.mjs";
import { PREPARED_ASSET_PREFIX, pngAsset } from "../images.mjs";
import { PRUNA_DEFAULTS } from "../pruna.mjs";
import { createApp } from "../server.mjs";
import { DEFAULTS } from "../workflow.mjs";
import { CATALOG, createImageLibraryFixture, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const panels = [
  ["Image Generation", "image-generation"],
  ["Image Edit", "image-edit"],
  ["Image 2 Image", "image-2-image"],
  ["Character", "character"],
  ["Video Generation", "video-generation"],
  ["Video Edit", "video-edit"],
  ["Post Processing", "post-processing"],
];
const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const image = { name: "layout-fixture.png", mimeType: "image/png", buffer: makePng(320, 480) };
const loras = [
  { name: CATALOG.loras[0], enabled: true, strength: 3.25, strengthClip: 0.45 },
  { name: CATALOG.loras[1], enabled: true, strength: 0.55, strengthClip: null },
];
const visionModel = "fixture-vl";
let visionRequests = 0;
let visionOffline = false;
const visionService = createServer((request, response) => {
  assert.equal(request.url, "/api/v1/models");
  visionRequests++;
  if (visionOffline) { response.writeHead(503).end(); return; }
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ models: [
    { type: "llm", key: visionModel, capabilities: { vision: true } },
    { type: "llm", key: "fixture-text", capabilities: { vision: false } },
  ] }));
});
visionService.listen(0, "127.0.0.1");
await once(visionService, "listening");
const library = await createImageLibraryFixture();
const refmodUserDirectory = join(library.directory, "refmods");
const mock = createMockComfy({
  previewPng: image.buffer, bundledVideoEnhance: true,
  pruna: {
    models: [...new Set([PRUNA_DEFAULTS.model, CHARACTER_SWAP_MODELS.model, VIDEO_REFERENCE_PACK.files[0].filename])],
    textEncoders: [...new Set([PRUNA_DEFAULTS.textEncoder, CHARACTER_SWAP_MODELS.textEncoder, CHARACTER_SWAP_MODELS.upsampler])],
    vaes: [...new Set([PRUNA_DEFAULTS.vae, CHARACTER_SWAP_MODELS.vae, "minimax_h3_video_vae_fp16.safetensors"])],
    loras: [CHARACTER_SWAP_MODELS.lora],
    refmods: [{ name: "Fixture", kind: "bundle" }],
    refmodFolders: [refmodUserDirectory],
  },
});
mock.server.listen(0, "127.0.0.1");
await once(mock.server, "listening");
let app, origin, profile = 0;
async function freshWorkspace(values) {
  if (app) {
    const closed = once(app, "close");
    app.close();
    app.closeAllConnections();
    await closed;
  }
  app = createApp({
    comfyUrl: `http://127.0.0.1:${mock.server.address().port}`,
    presetsFile: join(library.directory, "presets.json"),
    characterProfilesFile: join(library.directory, "characters.json"),
    characterSwapDirectory: join(library.directory, "character-swap"), refmodUserDirectory, ...library.options,
    workspaceDirectory: join(library.directory, `workspace-${++profile}`),
  });
  await once(app.listen(0, "127.0.0.1"), "listening");
  origin = `http://127.0.0.1:${app.address().port}`;
  if (values) {
    const response = await fetch(origin + "/api/workspace/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values }),
    });
    assert.ok(response.ok, await response.text());
  }
}

async function attach(page, picker, file = image) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), picker.click()]);
  await chooser.setFiles(file);
}

async function expectGenerateReady(page) {
  await page.locator("#generate:enabled").waitFor();
}

async function selectImageWorkflow(page, workflow, hash) {
  await page.locator("#workflow-select").selectOption(workflow);
  await page.waitForURL(`**/#${hash}`);
  await page.locator("#generation-form:not([inert])").waitFor();
}

async function submitGeneration(page) {
  const pending = page.waitForResponse((response) => response.url().endsWith("/api/generate") && response.request().method() === "POST");
  await page.locator("#generate").click();
  const response = await pending;
  assert.equal(response.status(), 200, await response.text());
  return response.json();
}

async function addCharacterLora(page, inspector, filename) {
  await inspector.getByRole("tab", { name: "LoRAs", exact: true }).click();
  await inspector.getByRole("button", { name: "Add", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Add LoRA", exact: true });
  await picker.locator(".lora-option").filter({ hasText: filename }).click();
  const strength = inspector.getByRole("slider", { name: /^Model strength of / });
  await strength.press("ArrowLeft");
  assert.equal(await strength.inputValue(), "0.95");
}

async function saveCharacterLoraPreset(page, inspector, name) {
  await inspector.getByRole("button", { name: "Save LoRA preset", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Save LoRA preset", exact: true });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Save preset", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
}

async function expectDesktopLayout(page, label, width) {
  const expected = ["compose-workspace", "workflow-inspector", "preview-workspace", "queue-panel"];
  const children = page.locator(".studio-grid > :not(#workspace-model-cover):visible");
  assert.deepEqual(await children.evaluateAll((elements) => elements.map((element) => element.id)), expected);
  const columns = await Promise.all((await children.all()).map((column) => column.boundingBox()));
  assert.ok(columns.every(Boolean), `${label} shows four workspace columns at ${width}px`);
  assert.ok(columns.every((column, index) => !index || column.x >= columns[index - 1].x + columns[index - 1].width - 1),
    `${label} shows its primary input, Settings, Preview and Queue in order at ${width}px`);
  assert.ok(columns.every((column) => Math.abs(column.y - columns[0].y) <= 1), `${label} columns are aligned at ${width}px`);
}

async function expectStableBounds(locator, baseline, message) {
  const box = await locator.boundingBox();
  assert.ok(box && baseline && ["x", "y", "width", "height"].every((key) => Math.abs(box[key] - baseline[key]) <= 1), message);
}

async function checkCharacterSwap(page, composer, inspector, queue, viewport) {
  const services = page.locator("#character-services");
  const remix = services.getByRole("link", { name: /^Photo Remix\b/ });
  const swap = services.getByRole("link", { name: /^Character Swap\b/ });
  assert.match(await swap.textContent(), /MiniMax H3 Image/);
  await swap.click();
  await page.waitForURL("**/#character-swap");
  await page.locator("#generation-form:not([inert])").waitFor();
  assert.equal(await page.getByRole("navigation", { name: "Workflows" }).getByRole("link", { name: "Character", exact: true }).getAttribute("aria-current"), "page");
  await expectDesktopLayout(page, "Character Swap", viewport.width);
  const loraTab = inspector.getByRole("tab", { name: "LoRAs", exact: true });
  const settingsTab = inspector.getByRole("tab", { name: "Settings", exact: true });
  await loraTab.waitFor();

  const prompt = composer.locator("#prompt");
  const generate = composer.getByRole("button", { name: "Swap character", exact: true });
  const chooseCharacter = composer.getByRole("button", { name: "Choose character", exact: true });
  const choosePose = composer.getByRole("button", { name: "Choose pose image", exact: true });
  const addReference = (number) => composer.getByRole("button", { name: `Add reference ${number}`, exact: true });
  const megapixels = inspector.getByRole("radiogroup", { name: "Megapixels", exact: true });
  const expandPrompt = inspector.getByRole("switch", { name: "Expand prompt", exact: true });
  const size = (value) => megapixels.getByRole("radio", { name: `${value} MP`, exact: true });
  await choosePose.waitFor();
  assert.equal(await composer.locator("#swap-pose-picture-number").textContent(), "<Picture 1>");
  await inspector.getByRole("heading", { name: "Canvas", exact: true }).waitFor();
  await megapixels.waitFor();
  assert.deepEqual(await megapixels.locator('input[type="radio"][name="swap-megapixels"]').evaluateAll((inputs) => inputs.map(({ value }) => value)), ["2", "4", "8", "16"]);
  for (const value of ["2", "4", "8", "16"]) assert.equal(await size(value).inputValue(), value);
  assert.equal(await size("16").isChecked(), true);
  assert.equal(await inspector.getByRole("heading", { name: "Sampling", exact: true }).count(), 0);
  assert.equal(await inspector.getByText("6 steps", { exact: true }).filter({ visible: true }).count(), 0);
  assert.equal(await inspector.locator('[data-pruna-mode="t2i"] select[data-setting="ratio"]').isVisible(), false);
  assert.equal(await inspector.getByRole("slider", { name: "Steps", exact: true }).count(), 0);
  await expandPrompt.waitFor();
  assert.equal(await expandPrompt.isChecked(), false);
  assert.equal(await inspector.locator("#pruna-upsampler").isVisible(), false);
  await inspector.getByRole("switch", { name: "Randomize seed", exact: true }).waitFor();
  assert.equal(await generate.isDisabled(), true);
  assert.equal(await prompt.evaluate((element) => element.required), false);
  assert.equal(await composer.getByRole("button", { name: /^Add reference \d$/ }).count(), 4);
  if (viewport.width !== 1366) return;

  const photo = (name, shade) => ({
    name: `${name}.png`, mimeType: "image/png", buffer: makePng(96, 96, () => [shade, 100, 140]),
  });
  const identityPhotos = Array.from({ length: 6 }, (_, index) => photo(`identity-${index + 1}`, 30 + index * 28));
  const idlePose = composer.locator('#swap-composition [data-character-slot="source"][aria-busy="false"]');
  await attach(page, choosePose);
  await idlePose.locator("[data-character-image]").waitFor();
  assert.equal(await generate.isDisabled(), true, "A pose alone cannot generate a Character Swap");
  const jobsBeforeProfile = mock.jobs.size;
  await composer.getByRole("button", { name: "New character", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Create character", exact: true });
  const name = editor.getByRole("textbox", { name: "Name", exact: true });
  const create = editor.getByRole("button", { name: "Create character", exact: true });
  assert.equal(await editor.getByRole("radio", { name: "Mosaic", exact: true }).isChecked(), true);
  await name.fill("Swap studio fixture");
  const pickPhotos = async (files) => {
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"), editor.getByRole("button", { name: "Add identity photos", exact: true }).click(),
    ]);
    assert.equal(chooser.isMultiple(), true);
    await chooser.setFiles(files);
  };
  await pickPhotos(identityPhotos[0]);
  const onlyPhoto = editor.getByRole("button", { name: "Remove identity photo 1", exact: true });
  await onlyPhoto.waitFor();
  assert.equal(await create.isDisabled(), true, "A profile needs at least two identity photos");
  await onlyPhoto.click();
  await pickPhotos(identityPhotos);
  const fullIdentity = editor.getByRole("button", { name: "Remove identity photo 6", exact: true });
  await fullIdentity.waitFor();
  assert.equal(await editor.getByRole("button", { name: "Add identity photos", exact: true }).count(), 0);

  await attach(page, editor.getByRole("button", { name: "Choose avatar", exact: true }));
  const avatarPreview = editor.getByRole("img", { name: "Avatar preview", exact: true });
  const zoom = editor.getByRole("slider", { name: "Zoom", exact: true });
  await avatarPreview.waitFor();
  assert.equal(await avatarPreview.evaluate((canvas) => getComputedStyle(canvas).borderRadius), "50%");
  await zoom.press("End");
  const bounds = await avatarPreview.boundingBox();
  const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + 25, center.y + 12);
  await page.mouse.up();
  const savedProfile = page.waitForResponse((response) => response.url().endsWith("/api/character-swap/profiles") && response.request().method() === "POST");
  await create.click();
  const profileResponse = await savedProfile;
  assert.equal(profileResponse.status(), 200, await profileResponse.text());
  const { profiles: [profile] } = await profileResponse.json();
  assert.equal(profile.identityMode, "mosaic");
  assert.equal(profile.images.length, 6);
  assert.equal(new Set(profile.images.map(({ id }) => id)).size, 6);
  assert.equal(profile.refmodStatus, undefined);
  assert.equal(mock.jobs.size, jobsBeforeProfile, "Saving a character does not enqueue a preparation job");
  assert.match(profile.cover, /^data:image\/jpeg;base64,/);
  assert.match(profile.coverSource, /^data:image\/jpeg;base64,/);
  assert.equal(profile.coverCrop.zoom, 3);
  assert.ok(profile.coverCrop.x < .5 && profile.coverCrop.y < .5);
  await editor.waitFor({ state: "hidden" });
  await expectGenerateReady(page);
  await chooseCharacter.getByText("Swap studio fixture", { exact: true }).waitFor();
  const selectedAvatar = chooseCharacter.locator("#swap-profile-cover");
  assert.equal(await selectedAvatar.getAttribute("src"), profile.cover);
  const removePose = composer.getByRole("button", { name: "Remove pose image", exact: true });
  await removePose.click();
  await removePose.waitFor({ state: "hidden" });
  await idlePose.waitFor();
  assert.equal(await generate.isDisabled(), true, "A saved character still needs a pose image");
  await attach(page, choosePose);
  await expectGenerateReady(page);

  const captureGenerate = () => page.waitForRequest((call) => call.url().endsWith("/api/generate") && call.method() === "POST");
  const firstRequest = captureGenerate();
  const { id } = await submitGeneration(page);
  const firstBody = (await firstRequest).postDataJSON();
  assert.equal(firstBody.panel, "character-swap");
  assert.equal(firstBody.characterProfileId, profile.id);
  assert.equal(firstBody.identityMode, "mosaic");
  assert.deepEqual(firstBody.identityPhotoIds, profile.images.map(({ id }) => id));
  assert.match(firstBody.source, /\.png$/i);
  assert.deepEqual(firstBody.references, []);
  assert.equal(firstBody.prompt, "");
  assert.equal(firstBody.prunaMP, "16");
  assert.equal(firstBody.upsamplePrompt, false);
  const firstGraph = mock.jobs.get(id).graph;
  assert.equal(firstGraph.pruna_model.inputs.unet_name, CHARACTER_SWAP_MODELS.model);
  assert.equal(firstGraph.pruna_conditioning.class_type, "MiniMaxH3ImageConditioning");
  assert.match(firstGraph.pruna_conditioning.inputs.prompt, /<Picture 1>.*<Picture 2>/);
  assert.equal(firstGraph.pruna_prompt, undefined);
  assert.equal(firstGraph.pruna_upsampler, undefined);
  assert.equal(Object.keys(firstGraph).some((key) => key.startsWith("pruna_vision_")), false);
  assert.equal(firstGraph.pruna_lora_1.inputs.lora_name, CHARACTER_SWAP_MODELS.lora);
  assert.equal(firstGraph.pruna_lora_2, undefined);
  assert.deepEqual(firstGraph.pruna_guider.inputs.model, ["pruna_lora_1", 0]);
  assert.deepEqual(firstGraph.pruna_sigmas.inputs, { model: ["pruna_lora_1", 0], scheduler: "simple", steps: 6, denoise: 1 });
  assert.equal(firstGraph.pruna_sampler.inputs.sampler_name, "lcm");
  const mosaicName = firstGraph.pruna_image_2.inputs.image;
  const mosaic = pngAsset(mock.uploads.get(mosaicName), 1);
  assert.deepEqual([mosaic.width, mosaic.height], [288, 192]);
  assert.ok(profile.images.every(({ id }) => mosaicName !== `${PREPARED_ASSET_PREFIX}${id}.png`));
  const expectedPictures = [firstBody.source, mosaicName];
  assert.equal(Object.values(firstGraph).filter((node) => node.class_type === "LoadImage").length, expectedPictures.length);
  for (const [index, filename] of expectedPictures.entries()) {
    const picture = index + 1;
    assert.equal(firstGraph[`pruna_image_${picture}`].inputs.image, filename);
    assert.deepEqual(firstGraph.pruna_conditioning.inputs[`images.image_${picture}`], [`pruna_image_${picture}`, 0]);
  }

  mock.jobs.get(id).status = "approval";
  const preview = page.getByRole("region", { name: "Preview and approval" });
  const comparison = preview.locator("#preview-comparison");
  const compare = preview.getByRole("switch", { name: "Compare before and after", exact: true });
  await comparison.waitFor();
  assert.equal(await compare.isChecked(), true);
  assert.ok((await comparison.locator(".comparison-before").getAttribute("src")).includes(firstBody.source));
  await compare.uncheck();
  await comparison.waitFor({ state: "hidden" });
  await compare.check();
  await comparison.waitFor();
  await preview.getByRole("button", { name: "Approve and save", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("#preview-badge").textContent === "SAVED");
  await comparison.waitFor();

  const [references] = await Promise.all([page.waitForEvent("filechooser"), addReference(1).click()]);
  await references.setFiles([1, 2, 3, 4].map((number) => photo(`reference-${number}`, number * 35)));
  for (const number of [1, 2, 3, 4]) {
    await composer.getByRole("button", { name: `Remove reference ${number}`, exact: true }).waitFor();
  }
  assert.equal(await addReference(5).count(), 0);
  const referenceNumbers = composer.locator("#swap-references-grid .swap-picture-number");
  assert.deepEqual(await referenceNumbers.allTextContents(), ["<Picture 3>", "<Picture 4>", "<Picture 5>", "<Picture 6>"]);
  await prompt.fill("Keep the pose and add a red jacket.");
  await megapixels.getByRole("radio", { name: "8 MP", exact: true }).check();
  assert.equal(await size("8").isChecked(), true);
  await size("8").press("ArrowLeft");
  assert.equal(await size("4").isChecked(), true);
  await expandPrompt.check();
  assert.equal(await expandPrompt.isChecked(), true);
  const swapLora = "H3/other.safetensors";
  await addCharacterLora(page, inspector, swapLora);
  const preset = inspector.getByRole("combobox", { name: "LoRA preset", exact: true });
  assert.equal(await preset.locator('option[value="Remix fixture"]').count(), 0);
  await saveCharacterLoraPreset(page, inspector, "Swap fixture");
  await settingsTab.click();
  const autoApprove = queue.getByRole("switch", { name: "Auto approve", exact: true });
  await autoApprove.check();
  const secondRequest = captureGenerate();
  const { id: referencedId } = await submitGeneration(page);
  const secondBody = (await secondRequest).postDataJSON();
  assert.equal(secondBody.characterProfileId, firstBody.characterProfileId);
  assert.equal(secondBody.autoApprove, true);
  assert.equal(secondBody.prompt, "Keep the pose and add a red jacket.");
  assert.equal(secondBody.prunaMP, "4");
  assert.equal(secondBody.upsamplePrompt, true);
  assert.equal(new Set(secondBody.references).size, 4);
  const secondGraph = mock.jobs.get(referencedId).graph;
  assert.equal(secondGraph.pruna_lora_1.inputs.strength_model, 1);
  assert.deepEqual(secondGraph.pruna_lora_2.inputs, { model: ["pruna_lora_1", 0], lora_name: swapLora, strength_model: 0.95 });
  assert.deepEqual(secondGraph.pruna_guider.inputs.model, ["pruna_lora_2", 0]);
  assert.equal(secondGraph.pruna_prompt.class_type, "TextGenerateV2");
  assert.equal(secondGraph.pruna_upsampler.inputs.clip_name, CHARACTER_SWAP_MODELS.upsampler);
  assert.deepEqual(secondGraph.pruna_conditioning.inputs.prompt, ["pruna_prompt", 0]);
  assert.equal(secondGraph.pruna_image_2.inputs.image, mosaicName);
  assert.deepEqual(secondGraph.pruna_prompt.inputs["images.image2"], ["pruna_vision_2", 0]);
  assert.match(secondGraph.pruna_prompt.inputs.prompt, /Keep the pose and add a red jacket\./);
  for (const [index, reference] of secondBody.references.entries()) {
    const picture = index + expectedPictures.length + 1;
    assert.equal(secondGraph[`pruna_image_${picture}`].inputs.image, reference);
    assert.deepEqual(secondGraph.pruna_conditioning.inputs[`images.image_${picture}`], [`pruna_image_${picture}`, 0]);
    assert.deepEqual(secondGraph.pruna_prompt.inputs[`images.image${picture}`], [`pruna_vision_${picture}`, 0]);
  }
  const autoApprovedRow = queue.locator(`#queue-${referencedId}`);
  await autoApprovedRow.waitFor();
  mock.jobs.get(referencedId).status = "approval";
  await autoApprovedRow.waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector("#preview-badge").textContent === "SAVED");
  assert.equal(mock.jobs.get(referencedId).status, "saved");
  await autoApprove.uncheck();
  await composer.getByRole("button", { name: "Remove reference 1", exact: true }).click();
  await addReference(4).waitFor();
  assert.deepEqual(await referenceNumbers.allTextContents(), ["<Picture 3>", "<Picture 4>", "<Picture 5>"]);

  await remix.click();
  await page.waitForURL("**/#character");
  await page.locator("#generation-form:not([inert])").waitFor();
  await loraTab.click();
  assert.equal(await inspector.getByRole("button", { name: "Replace other", exact: true }).count(), 0);
  assert.equal(await preset.locator('option[value="Remix fixture"]').count(), 1);
  assert.equal(await preset.locator('option[value="Swap fixture"]').count(), 0);
  await composer.locator("#character-profile-pick").click();
  const remixPicker = page.getByRole("dialog", { name: "Characters", exact: true });
  await remixPicker.getByText("No saved characters yet.").waitFor();
  await remixPicker.getByRole("button", { name: "Close character library", exact: true }).click();
  await swap.click();
  await page.waitForURL("**/#character-swap");
  await page.reload();
  await chooseCharacter.getByText("Swap studio fixture", { exact: true }).waitFor();
  await loraTab.click();
  assert.equal(await inspector.getByRole("slider", { name: "Model strength of other", exact: true }).inputValue(), "0.95");
  assert.equal(await preset.inputValue(), "Swap fixture");
  await settingsTab.click();
  await size("4").waitFor();
  assert.equal(await size("4").isChecked(), true);
  assert.equal(await expandPrompt.isChecked(), true);
  assert.equal(await selectedAvatar.getAttribute("src"), profile.cover);
  await chooseCharacter.click();
  const picker = page.getByRole("dialog", { name: "Characters", exact: true });
  await picker.getByRole("button", { name: /Swap studio fixture/ }).click();
  await picker.waitFor({ state: "hidden" });

  await composer.getByRole("button", { name: "Edit character", exact: true }).click();
  const edit = page.getByRole("dialog", { name: "Edit character", exact: true });
  const individual = edit.getByRole("radio", { name: "Individual", exact: true });
  const identityNumbers = edit.locator("#swap-identity-grid .swap-picture-number");
  assert.equal(await edit.getByRole("radio", { name: "Mosaic", exact: true }).isChecked(), true);
  await edit.getByRole("img", { name: "Avatar preview", exact: true }).waitFor();
  assert.equal(await edit.getByRole("slider", { name: "Zoom", exact: true }).inputValue(), "3");
  await edit.getByRole("button", { name: "Remove avatar", exact: true }).click();
  await edit.getByRole("button", { name: "Choose avatar", exact: true }).waitFor();
  assert.equal(await edit.getByRole("button", { name: /^Remove identity photo \d$/ }).count(), 6);
  await individual.check();
  const identityPictures = ["<Picture 2>", "<Picture 3>", "<Picture 4>", "<Picture 5>", "<Picture 6>", "<Picture 7>"];
  assert.deepEqual(await identityNumbers.allTextContents(), identityPictures);
  await edit.getByRole("textbox", { name: "Name", exact: true }).fill("Edited swap fixture");
  await edit.getByRole("button", { name: "Save changes", exact: true }).click();
  await edit.waitFor({ state: "hidden" });
  await chooseCharacter.getByText("Edited swap fixture", { exact: true }).waitFor();
  assert.equal(await selectedAvatar.isVisible(), false);
  const individualReferencePictures = ["<Picture 8>", "<Picture 9>", "<Picture 10>"];
  assert.deepEqual(await referenceNumbers.allTextContents(), individualReferencePictures);
  await page.reload();
  await expectGenerateReady(page);
  assert.deepEqual(await referenceNumbers.allTextContents(), individualReferencePictures);
  const individualRequest = captureGenerate();
  const { id: individualId } = await submitGeneration(page);
  const individualBody = (await individualRequest).postDataJSON();
  assert.equal(individualBody.identityMode, "individual");
  assert.equal(individualBody.upsamplePrompt, true);
  assert.deepEqual(individualBody.identityPhotoIds, firstBody.identityPhotoIds);
  const { graph: individualGraph } = mock.jobs.get(individualId);
  const individualFiles = [individualBody.source,
    ...individualBody.identityPhotoIds.map((id) => `${PREPARED_ASSET_PREFIX}${id}.png`), ...individualBody.references];
  assert.equal(Object.values(individualGraph).filter((node) => node.class_type === "LoadImage").length, 10);
  for (const [index, filename] of individualFiles.entries()) {
    const picture = index + 1;
    assert.equal(individualGraph[`pruna_image_${picture}`].inputs.image, filename);
    assert.deepEqual(individualGraph.pruna_conditioning.inputs[`images.image_${picture}`], [`pruna_image_${picture}`, 0]);
    assert.deepEqual(individualGraph.pruna_prompt.inputs[`images.image${picture}`], [`pruna_vision_${picture}`, 0]);
  }
  const individualPrompt = individualGraph.pruna_prompt.inputs.prompt;
  assert.ok(individualPrompt.includes(`Use ${identityPictures.join(", ")} only for the person's identity.`));
  assert.ok(individualPrompt.includes(`Use ${individualReferencePictures.join(", ")} only for the clothing`));
  const individualRow = queue.locator(`#queue-${individualId}`);
  await individualRow.locator(".queue-cancel").click();
  await individualRow.waitFor({ state: "detached" });
  assert.equal([...mock.jobs.values()].filter(({ graph }) => graph.swap_identity_save).length, 0, "Profile edits and swaps do not queue RefMod preparation");
  await composer.getByRole("button", { name: "Edit character", exact: true }).click();
  assert.equal(await individual.isChecked(), true);
  const deleteAction = edit.getByRole("button", { name: "Delete", exact: true });
  const [removeBox, cancelBox, saveBox] = await Promise.all([
    deleteAction.boundingBox(),
    edit.getByRole("button", { name: "Cancel", exact: true }).boundingBox(),
    edit.getByRole("button", { name: "Save changes", exact: true }).boundingBox(),
  ]);
  assert.ok(removeBox && cancelBox && saveBox && cancelBox.x - (removeBox.x + removeBox.width) > saveBox.x - (cancelBox.x + cancelBox.width),
    "Swap places Delete separately on the left like Photo Remix");
  await deleteAction.click();
  const confirmation = page.getByRole("dialog", { name: "Delete character", exact: true });
  await confirmation.getByRole("button", { name: "Delete character", exact: true }).click();
  await edit.waitFor({ state: "hidden" });
  await chooseCharacter.getByText("No character selected", { exact: true }).waitFor();
  assert.equal(await generate.isDisabled(), true);

  await composer.getByRole("button", { name: "New character", exact: true }).click();
  const dropped = await page.evaluateHandle((files) => {
    const transfer = new DataTransfer();
    for (const { name, bytes } of files) {
      transfer.items.add(new File([Uint8Array.from(atob(bytes), (letter) => letter.charCodeAt(0))], name, { type: "image/png" }));
    }
    return transfer;
  }, identityPhotos.map(({ name, buffer }) => ({ name, bytes: buffer.toString("base64") })));
  await editor.locator("#swap-identity-drop").dispatchEvent("drop", { dataTransfer: dropped });
  await dropped.dispose();
  await fullIdentity.waitFor();
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
}

let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge" });
  for (const viewport of [{ width: 1366, height: 768 }, { width: 1440, height: 900 }, { width: 2560, height: 1440 }]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await freshWorkspace({
      "workflow-studio.krea2.settings": { loras },
      "workflow-studio.character.settings": {
        characterLora: loras[0].name, characterLoraStrength: 0.65,
        lm: { host: "127.0.0.1", port: visionService.address().port },
      },
    });
    await page.goto(origin);
    await page.waitForLoadState("networkidle");
    const navigation = page.getByRole("navigation", { name: "Workflows" });
    assert.deepEqual(await navigation.getByRole("link").evaluateAll((links) => links.map((link) => (
      [link.textContent.trim(), link.hash.slice(1)]
    ))), panels);
    const lastTab = await navigation.getByRole("link").last().boundingBox();
    const connection = await page.locator("#connection").boundingBox();
    assert.ok(lastTab.x + lastTab.width <= connection.x, `Workflow tabs and connection do not overlap at ${viewport.width}px`);
    const inspector = page.locator("#workflow-inspector");
    const composer = page.locator("#compose-workspace");
    const preview = page.getByRole("region", { name: "Preview and approval" });
    const canvas = preview.locator("#preview-canvas");
    const queue = page.locator("#queue-panel");
    const inspectorContent = inspector.locator(".inspector-content");
    const inspectorTabs = inspector.getByRole("tablist");
    const leftColumnsWidth = async () => {
      const [prompt, settings] = await Promise.all([composer.boundingBox(), inspector.boundingBox()]);
      return settings.x + settings.width - prompt.x;
    };
    const expectInspectorTab = async (expected) => {
      const selected = inspectorTabs.getByRole("tab", { selected: true });
      const shown = inspectorContent.getByRole("tabpanel");
      assert.equal(await selected.count(), 1);
      assert.equal(await shown.count(), 1);
      assert.equal(await shown.getAttribute("id"), await selected.getAttribute("aria-controls"));
      assert.equal(await shown.getAttribute("aria-labelledby"), await selected.getAttribute("id"));
      if (expected) assert.equal(await selected.getAttribute("data-inspector-target"), expected);
    };
    const openInspector = async (section) => {
      await inspectorTabs.locator(`#inspector-tab-${section}`).click();
      await expectInspectorTab(section);
    };
    const expectAdvancedFields = async (...fields) => {
      await openInspector("advanced");
      for (const field of fields) await inspector.locator(field).waitFor();
    };
    for (const [label, hash] of panels) {
      const link = navigation.getByRole("link", { name: label, exact: true });
      await link.click();
      await page.getByRole("heading", { level: 1, name: label, exact: true }).waitFor();
      await inspector.locator("#generation-form:not([inert])").waitFor();
      assert.equal(new URL(page.url()).hash, "#" + hash);
      assert.equal(await link.getAttribute("aria-current"), "page");
      assert.equal(await navigation.locator('[aria-current="page"]').count(), 1);
      await preview.waitFor();
      assert.equal(await queue.locator("summary").count(), 0, `${label} queue has a persistent header`);
      assert.equal(await queue.locator("#queue-empty").isVisible(), true);
      await composer.locator("#generate").waitFor();
      for (const id of ["prompt", "generate"]) {
        assert.equal(await composer.locator(`#${id}`).evaluate((control) => control.form?.id), "generation-form");
      }
      await expectDesktopLayout(page, label, viewport.width);
      assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1),
        `${label} fits the desktop viewport at ${viewport.width}px`);
      assert.match(await inspectorContent.evaluate((element) => getComputedStyle(element).overflowY), /^(auto|scroll)$/,
        `${label} inspector scrolls independently at ${viewport.width}px`);
      if (hash === "post-processing") {
        assert.equal(await inspectorTabs.count(), 0);
      } else {
        assert.ok(await inspectorTabs.getByRole("tab").count() > 0, `${label} has inspector tabs`);
        await expectInspectorTab();
        const initialTab = await inspectorTabs.getByRole("tab", { selected: true }).getAttribute("data-inspector-target");
        const modelFields = hash === "video-generation"
          ? ["#video-model", "#video-text-encoder", "#video-vae", "#video-audio-vae"]
          : hash === "video-edit" ? ['#ve-models [data-setting="model"]']
          : ["#model", "#text-encoder", "#vae"];
        await expectAdvancedFields(...modelFields);
        if (["character", "image-2-image"].includes(hash)) {
          assert.equal(await inspector.getByRole("slider", { name: "Denoise", exact: true }).count(), 0, `${label} keeps Denoise in Settings`);
        }
        await openInspector(initialTab);
      }
      if (process.env.STUDIO_QA_ARTIFACTS) {
        await page.evaluate(() => document.fonts.ready);
        await page.mouse.move(viewport.width - 4, viewport.height - 4);
        await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, `${hash}-${viewport.width}.png`), animations: "disabled" });
      }

      if (hash === "image-generation") {
        const workflow = page.getByRole("combobox", { name: "Workflow", exact: true });
        const [titleBounds, workflowBounds] = await Promise.all([page.locator("#workspace-title").boundingBox(), workflow.boundingBox()]);
        assert.ok(titleBounds && workflowBounds && workflowBounds.x >= titleBounds.x + titleBounds.width && workflowBounds.x - titleBounds.x - titleBounds.width <= 40,
          "The workflow picker sits beside the workspace title");
        assert.equal(await workflow.inputValue(), "krea2");
        await openInspector("settings");
        const steps = inspector.locator('input[type="number"]#steps');
        const slider = inspector.locator('input[type="range"]#steps-slider');
        const initialSteps = Number(await steps.inputValue());
        const sampling = inspector.getByRole("button", { name: "Sampling", exact: true });
        await sampling.click();
        await steps.waitFor({ state: "hidden" });
        assert.equal(await sampling.getAttribute("aria-expanded"), "false");
        await sampling.press("Enter");
        await steps.waitFor();
        assert.equal(Number(await steps.inputValue()), initialSteps);
        const finishSwitch = inspector.getByRole("checkbox", { name: "Enable Photo Finish", exact: true });
        const finish = inspector.getByRole("button", { name: "Photo Finish", exact: true });
        await finishSwitch.uncheck();
        await finishSwitch.check();
        await finish.click();
        await inspector.locator("#finish-body").waitFor({ state: "hidden" });
        assert.equal(await finishSwitch.isChecked(), true, "Folding Photo Finish keeps the effect enabled");
        await finishSwitch.uncheck();
        await finishSwitch.check();
        await inspector.locator("#finish-body").waitFor();
        assert.equal(await finish.getAttribute("aria-expanded"), "true");
        await finishSwitch.uncheck();
        const sliderFocus = () => slider.evaluate((range) => {
          const style = getComputedStyle(range);
          return { outline: style.outlineStyle, thumb: !!style.getPropertyValue("--range-thumb-focus").trim() };
        });
        await slider.click();
        assert.deepEqual(await sliderFocus(), { outline: "none", thumb: false });
        await steps.fill(String(initialSteps));
        await steps.press("Shift+Tab");
        assert.equal(await slider.evaluate((range) => document.activeElement === range), true);
        assert.deepEqual(await sliderFocus(), { outline: "none", thumb: true });
        assert.equal(await steps.getAttribute("min"), "1");
        assert.equal(await steps.getAttribute("max"), "10000");
        assert.equal(await slider.getAttribute("step"), "1");
        assert.equal(await slider.getAttribute("max"), "64");
        assert.equal(Number(await slider.inputValue()), initialSteps);
        await slider.press("ArrowRight");
        assert.equal(Number(await steps.inputValue()), initialSteps + 1);
        await steps.fill("96");
        assert.equal(await slider.inputValue(), "96");
        const widenedMax = Number(await slider.getAttribute("max"));
        assert.ok(widenedMax >= 96);
        await slider.press("ArrowLeft");
        assert.equal(await steps.inputValue(), "95");
        assert.equal(Number(await slider.getAttribute("max")), widenedMax, "Slider adjustments keep the extended scale stable");
        await page.reload(); await page.waitForLoadState("networkidle");
        await openInspector("settings");
        assert.equal(await steps.inputValue(), "95");
        assert.equal(await slider.inputValue(), "95");
        assert.ok(Number(await slider.getAttribute("max")) >= 95, "Reload restores the extended slider scale");
        await steps.fill(String(initialSteps));
        assert.equal(Number(await steps.inputValue()), initialSteps);
        assert.equal(Number(await slider.inputValue()), initialSteps);
        assert.equal(await slider.getAttribute("max"), "64");
        await openInspector("loras");
        const channels = inspector.locator(".lora-row .lora-channel");
        const ranges = await channels.getByRole("slider").all();
        assert.equal(ranges.length, loras.length + 1, "Only LoRAs with separate CLIP weights have an extra slider");
        for (const range of ranges) {
          assert.equal(await range.getAttribute("min"), "-4");
          assert.equal(await range.getAttribute("max"), "2");
          assert.equal(await range.getAttribute("step"), "0.05");
        }
        const overflow = await channels.locator("input:visible, button:visible").evaluateAll((controls) => controls.filter((control) => {
          const field = control.getBoundingClientRect();
          return [control.closest(".lora-channel"), control.closest(".lora-row")].some((container) => {
            const bounds = container.getBoundingClientRect();
            return field.left < bounds.left - 1 || field.right > bounds.right + 1 ||
              field.top < bounds.top - 1 || field.bottom > bounds.bottom + 1;
          });
        }).map((control) => control.getAttribute("aria-label")));
        assert.deepEqual(overflow, [], `All Model and CLIP strengths fit their rows at ${viewport.width}px`);
        const [legacy, clip, model] = await channels.all();
        const [legacyRange, clipRange, modelRange] = ranges;
        const modelValue = model.locator(".lora-value");
        const modelEditor = model.getByRole("spinbutton");
        assert.equal(await legacyRange.inputValue(), "2");
        assert.equal(await legacy.locator(".lora-value").textContent(), "3.25");
        await clipRange.press("ArrowRight");
        assert.equal(await clip.locator(".lora-value").textContent(), "0.5");
        await modelRange.scrollIntoViewIfNeeded();
        const track = await modelRange.boundingBox();
        await page.mouse.move(track.x + track.width / 2, track.y + track.height / 2);
        await page.mouse.down();
        let steppedStrength;
        try {
          await page.mouse.move(track.x + track.width * 0.583, track.y - 20, { steps: 5 });
          assert.equal(await modelRange.getAttribute("step"), "any");
          const position = Number(await modelRange.inputValue());
          steppedStrength = Math.round(position * 20) / 20;
          assert.ok(Math.abs(position - steppedStrength) > 0.0001, "The thumb moves between steps while dragging");
          assert.equal(await modelValue.textContent(), String(steppedStrength), "The displayed strength still uses 0.05 steps");
        } finally {
          await page.mouse.up();
        }
        assert.equal(await modelRange.getAttribute("step"), "0.05");
        assert.equal(await modelRange.inputValue(), String(steppedStrength), "The thumb snaps to the displayed value on release");
        await modelRange.press("Home");
        await modelRange.press("ArrowRight");
        assert.equal(await modelValue.textContent(), "-3.95");
        assert.equal(await modelEditor.isVisible(), false);
        await modelValue.dblclick();
        assert.equal(await modelEditor.evaluate((editor) => document.activeElement === editor), true);
        await modelEditor.fill("1.37");
        await modelEditor.press("Enter");
        assert.equal(await modelRange.inputValue(), "1.35");
        assert.equal(await modelValue.textContent(), "1.37", "Direct entry keeps its exact value");
        await modelValue.press("Enter");
        await modelEditor.fill("-4");
        await modelEditor.press("Escape");
        assert.equal(await modelValue.textContent(), "1.37");
        assert.equal(await modelValue.evaluate((button) => document.activeElement === button), true);
        await modelValue.press("Space");
        await modelEditor.fill("101");
        await modelRange.focus();
        assert.equal(await modelValue.textContent(), "1.37", "Blurring an invalid edit keeps the prior value");
        if (process.env.STUDIO_QA_ARTIFACTS) await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, `loras-${viewport.width}.png`), animations: "disabled" });
        await openInspector("settings");
        const generate = composer.locator("#generate");
        const prompt = composer.locator("#prompt");
        const expandPrompt = composer.locator("#expand-prompt");
        const seedField = inspector.locator("#seed");
        const randomizeSeed = inspector.getByRole("switch", { name: "Randomize seed", exact: true });
        const previousSeed = await seedField.inputValue();
        assert.equal(await randomizeSeed.isChecked(), true);
        const longPrompt = Array.from({ length: 90 }, (_, index) => `Garden detail ${index + 1}: soft evening light.`).join("\n");
        const initialPreview = await canvas.boundingBox();
        await prompt.fill(longPrompt);
        assert.ok(await prompt.evaluate((element) => element.scrollHeight > element.clientHeight), "Long text scrolls inside the compact prompt");
        await expectStableBounds(canvas, initialPreview, "Long prompt leaves preview geometry stable");
        const pending = page.waitForResponse((response) => response.url().endsWith("/api/generate") && response.request().method() === "POST");
        await generate.click();
        const response = await pending;
        assert.equal(response.status(), 200, await response.text());
        const { id, seed } = await response.json();
        const jobRow = queue.locator(`#queue-${id}`);
        await jobRow.waitFor();
        const selection = jobRow.locator(".queue-select");
        const cancel = jobRow.getByRole("button", { name: /Cancel job/ });
        const [rowBounds, selectionBounds, cancelBounds] = await Promise.all([
          jobRow.boundingBox(), selection.boundingBox(), cancel.boundingBox(),
        ]);
        assert.ok(rowBounds.height <= 56, "Long queue labels keep the compact row height");
        assert.ok(cancelBounds.width >= 28 && selectionBounds.x + selectionBounds.width <= cancelBounds.x, "Selection and cancellation have separate hit areas");
        assert.match(await selection.getAttribute("aria-label"), /Garden detail 1/);
        assert.ok(await jobRow.locator(".queue-title").evaluate((title) => title.scrollWidth > title.clientWidth));
        assert.equal(mock.jobs.get(id).graph["2"].inputs.seed, seed);
        assert.equal(mock.jobs.get(id).graph["55"].inputs.lora_1.strength, 3.25, "An existing LoRA strength outside the slider range is preserved");
        assert.equal(mock.jobs.get(id).graph["55"].inputs.lora_1.strengthTwo, 0.5);
        assert.equal(mock.jobs.get(id).graph["55"].inputs.lora_2.strength, 1.37);
        assert.notEqual(String(seed), previousSeed);
        assert.equal(await seedField.inputValue(), String(seed), "The displayed seed is the value sent to ComfyUI");
        await randomizeSeed.press("Space");
        assert.equal(await randomizeSeed.isChecked(), false);
        assert.equal(await seedField.isEnabled(), true);
        assert.equal(await seedField.inputValue(), String(seed), "Turning off randomization retains the accepted seed");
        mock.jobs.get(id).status = "approval";
        await preview.locator("#preview-image").waitFor();
        await preview.locator("#preview-media-info").waitFor();
        assert.match(await preview.locator("#preview-media-info").textContent(), /^\d+ × \d+$/);
        const renderedPreview = await canvas.boundingBox();
        const openQueue = await queue.boundingBox();
        const compactComposer = await composer.boundingBox();
        const compactLeft = await leftColumnsWidth();
        const textarea = await prompt.elementHandle();
        await expandPrompt.press("Enter");
        assert.equal(await expandPrompt.getAttribute("aria-expanded"), "true");
        assert.equal(await expandPrompt.getAttribute("aria-label"), "Narrow prompt");
        assert.equal(await expandPrompt.locator("use").getAttribute("href"), "#prompt-narrow-icon");
        assert.ok((await composer.boundingBox()).width > compactComposer.width, "Expanding widens the Prompt column");
        assert.ok(Math.abs(await leftColumnsWidth() - compactLeft) <= 1, "Expansion keeps the combined Prompt and Settings width");
        assert.ok(await textarea.evaluate((element) => document.activeElement === element), "Expansion focuses the original prompt");
        const expandedText = longPrompt + "\nKeep the original color palette.";
        await prompt.fill(expandedText);
        await expectStableBounds(canvas, renderedPreview, "Expanded prompt leaves the rendered preview in place");
        await expectStableBounds(queue, openQueue, "Expanded prompt leaves the queue in place");
        assert.equal(await preview.locator("#preview-image").isVisible(), true);
        assert.equal(await queue.locator(`#queue-${id}`).isVisible(), true);
        assert.ok(await generate.evaluate((button) => {
          const { left, top, width, height } = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(left + width / 2, top + height / 2));
        }), "Generate stays reachable while the prompt is expanded");
        if (process.env.STUDIO_QA_ARTIFACTS) await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, `prompt-expanded-${viewport.width}.png`), animations: "disabled" });
        await page.keyboard.press("Escape");
        assert.equal(await expandPrompt.getAttribute("aria-expanded"), "false");
        assert.equal(await expandPrompt.getAttribute("aria-label"), "Widen prompt");
        assert.equal(await expandPrompt.locator("use").getAttribute("href"), "#prompt-widen-icon");
        assert.equal(await prompt.inputValue(), expandedText);
        assert.equal(new URL(page.url()).hash, "#image-generation");
        await expectDesktopLayout(page, label, viewport.width);
        await expectStableBounds(composer, compactComposer, "Escape restores the compact Prompt width");
        await expectStableBounds(canvas, renderedPreview, "Restoring the control split leaves preview geometry stable");
        await textarea.dispose();
        if (process.env.STUDIO_QA_ARTIFACTS) await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, `review-${viewport.width}.png`), animations: "disabled" });
        if (viewport.width === 1440) {
          const reviewedImage = await preview.locator("#preview-image").getAttribute("src");
          await selectImageWorkflow(page, "h3-image", "image-generation-h3");
          await inspector.getByRole("radiogroup", { name: "Megapixels" }).waitFor();
          await expectAdvancedFields("#pruna-model", "#pruna-encoder", "#pruna-vae", "#pruna-upsampler");
          await openInspector("settings");
          await expectDesktopLayout(page, "MiniMax H3 Image generation", viewport.width);
          assert.equal(await link.getAttribute("aria-current"), "page");
          assert.equal(await prompt.inputValue(), expandedText, "A new workflow starts with the visible prompt");
          assert.equal(await composer.locator("#pruna-source-slot").isVisible(), false);
          assert.equal(await selection.getAttribute("aria-pressed"), "true");
          assert.equal(await preview.locator("#preview-image").getAttribute("src"), reviewedImage);
          await expectStableBounds(canvas, renderedPreview, "Switching workflows leaves the reviewed image in place");
          await expectStableBounds(queue, openQueue, "Switching workflows leaves the queue in place");
          const h3Prompt = "A quiet H3 generation draft.";
          await prompt.fill(h3Prompt);
          const { id: h3Id } = await submitGeneration(page);
          const h3Graph = mock.jobs.get(h3Id).graph;
          assert.equal(h3Graph.pruna_conditioning.class_type, "MiniMaxH3ImageConditioning");
          assert.equal(h3Graph.pruna_conditioning.inputs.prompt, h3Prompt);
          assert.equal(h3Graph.pruna_image_1, undefined);
          const h3Row = queue.locator(`#queue-${h3Id}`);
          assert.match(await h3Row.locator(".queue-select").getAttribute("aria-label"), /MiniMax H3 Image/);
          assert.equal(mock.jobs.get(h3Id).status, "queued");
          await selectImageWorkflow(page, "krea2", "image-generation");
          await inspector.locator("#steps").waitFor();
          assert.equal(await prompt.inputValue(), expandedText, "Each workflow keeps its own draft");
          assert.equal(await selection.getAttribute("aria-pressed"), "true");
          assert.equal(await preview.locator("#preview-image").getAttribute("src"), reviewedImage);
          await h3Row.locator(".queue-cancel").click();
          await h3Row.waitFor({ state: "detached" });
          await page.goBack();
          await inspector.getByRole("radiogroup", { name: "Megapixels" }).waitFor();
          assert.equal(new URL(page.url()).hash, "#image-generation-h3");
          assert.equal(await prompt.inputValue(), h3Prompt);
          await page.goForward();
          await inspector.locator("#steps").waitFor();
          assert.equal(await prompt.inputValue(), expandedText);
        }
        await preview.getByRole("button", { name: "Open image viewer" }).click();
        await page.locator("#image-dialog[open]").waitFor();
        await page.keyboard.press("Escape");
        await page.locator("#image-dialog").waitFor({ state: "hidden" });
        await page.route("**/api/decision", (route) => route.fulfill({ status: 503, json: { error: "Approval temporarily unavailable." } }), { times: 1 });
        await preview.locator("#accept").click();
        await preview.locator("#result-error").waitFor();
        assert.equal(await composer.locator("#form-error").isVisible(), false);
        await preview.locator("#accept").click();
        await page.waitForFunction(() => document.querySelector("#preview-badge").textContent === "SAVED");
        if (viewport.width === 1440) {
          await page.reload(); await page.waitForLoadState("networkidle");
          await openInspector("settings");
          assert.equal(await randomizeSeed.isChecked(), false);
          assert.equal(await seedField.inputValue(), String(seed));
          const fixedResponse = page.waitForResponse((response) => response.url().endsWith("/api/generate") && response.request().method() === "POST");
          await generate.click();
          const fixed = await fixedResponse;
          assert.equal(fixed.status(), 200, await fixed.text());
          const { id: fixedId, seed: fixedSeed } = await fixed.json();
          assert.equal(fixedSeed, seed);
          assert.equal(mock.jobs.get(fixedId).graph["2"].inputs.seed, seed, "The next job reuses the locked seed");
          mock.jobs.get(fixedId).status = "approval";
          await preview.locator("#deny:enabled").click();
          await page.waitForFunction(() => document.querySelector("#preview-badge").textContent === "DISCARDED");
        }
      } else if (hash === "image-edit") {
        assert.equal(await page.locator("#generate").isDisabled(), true);
        await expectInspectorTab("settings");
        assert.equal(await inspectorTabs.getByRole("tab", { name: "Input", exact: true }).count(), 0);
        const prompt = await composer.locator("#prompt").boundingBox();
        const picker = composer.locator("#source-pick");
        const source = await picker.boundingBox();
        const action = await composer.locator("#generate").boundingBox();
        assert.ok(prompt && source && action && prompt.y + prompt.height <= source.y && source.y + source.height <= action.y,
          "The compact prompt, source picker, and edit action fit in the left column");
        await attach(page, picker);
        await composer.locator("#source-thumbnail").waitFor();
        const processing = composer.locator("#processing-size");
        assert.equal(await processing.evaluate((control) => control.form?.id), "generation-form");
        await processing.selectOption("1");
        assert.equal(await processing.inputValue(), "1");
        await composer.locator("#reference-input summary").click();
        await attach(page, composer.locator("#reference-pick"));
        await composer.locator("#reference-thumbnail").waitFor();
        await expectInspectorTab("settings");
        await expectGenerateReady(page);
        if (process.env.STUDIO_QA_ARTIFACTS && viewport.width === 1440) {
          await composer.locator(".edit-inputs").evaluate((element) => { element.scrollTop = 0; });
          await page.mouse.move(viewport.width - 4, viewport.height - 4);
          await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, "image-edit-input-1440.png"), animations: "disabled" });
        }
        await openInspector("mask");
        assert.equal(await composer.locator("#source-thumbnail").isVisible(), true);
        assert.equal(await composer.locator("#reference-thumbnail").isVisible(), true);
        const draft = composer.locator("#prompt");
        const kleinPrompt = "Keep the silhouette and soften the light.";
        await draft.fill(kleinPrompt);
        if (viewport.width === 1440) {
          const { id } = await submitGeneration(page);
          const graph = mock.jobs.get(id).graph;
          assert.equal(graph.sigmas.class_type, "Flux2Scheduler");
          assert.equal(graph.source.class_type, "LoadImage");
          assert.equal(graph.reference.class_type, "LoadImage");
          const row = queue.locator(`#queue-${id}`);
          await row.locator(".queue-cancel").click();
          await row.waitFor({ state: "detached" });
        }
        await selectImageWorkflow(page, "h3-image", "image-edit-h3");
        const h3Source = composer.locator("#pruna-source-slot img");
        await h3Source.waitFor();
        await page.waitForFunction(() => document.querySelector("#pruna-source-slot img").naturalWidth > 0);
        assert.equal(await h3Source.evaluate((media) => media.naturalWidth), 320);
        assert.equal(await draft.inputValue(), kleinPrompt);
        assert.equal(await composer.locator("#source-thumbnail").isVisible(), false);
        assert.equal(await inspectorTabs.getByRole("tab", { name: "Mask", exact: true }).count(), 0);
        assert.equal(await inspectorTabs.getByRole("tab", { name: "Input", exact: true }).count(), 0);
        assert.equal(await page.locator("#pruna-reference-count").textContent(), "0 / 15");
        await expectDesktopLayout(page, "MiniMax H3 Image edit", viewport.width);
        if (viewport.width === 1440) {
          await openInspector("settings");
          const megapixels = inspector.getByRole("radiogroup", { name: "Megapixels" });
          const sampler = inspector.getByRole("radiogroup", { name: "Sampler" });
          await megapixels.getByRole("radio", { name: "8 MP", exact: true }).check();
          await sampler.getByRole("radio", { name: "Euler" }).press("ArrowRight");
          assert.equal(await sampler.getByRole("radio", { name: "LCM" }).isChecked(), true);
          await composer.locator("#pruna-reference-slots input").first().setInputFiles(image);
          await page.locator("#pruna-reference-count").filter({ hasText: "1 / 15" }).waitFor({ state: "attached" });
          await draft.fill("Use the warm light in <Picture 2>.");
          const { id } = await submitGeneration(page);
          const graph = mock.jobs.get(id).graph;
          assert.equal(graph.pruna_conditioning.class_type, "MiniMaxH3ImageConditioning");
          assert.equal(graph.pruna_conditioning.inputs.width, 2368);
          assert.equal(graph.pruna_conditioning.inputs.height, 3552);
          assert.equal(graph.pruna_sampler.inputs.sampler_name, "lcm");
          assert.deepEqual(graph.pruna_conditioning.inputs["images.image_1"], ["pruna_image_1", 0]);
          assert.deepEqual(graph.pruna_conditioning.inputs["images.image_2"], ["pruna_image_2", 0]);
          const row = queue.locator(`#queue-${id}`);
          await row.locator(".queue-cancel").click();
          await row.waitFor({ state: "detached" });
        }
        await openInspector("refmod");
        const refmod = inspector.locator("#pruna-refmod"), refmodEnabled = inspector.locator("#pruna-refmod-enabled");
        const refmodStrength = inspector.locator("#pruna-refmod-range");
        assert.deepEqual(await refmod.locator("option").evaluateAll((options) => options.map((option) => option.value)), ["Fixture"]);
        assert.equal(await refmod.inputValue(), "Fixture");
        assert.equal(await refmodEnabled.isChecked(), false);
        assert.equal(await refmod.isVisible(), false);
        assert.equal(await inspector.locator("#refmod-create").isVisible(), true);
        assert.equal(await refmodStrength.isVisible(), false);
        await refmodEnabled.check();
        await refmod.waitFor();
        await refmodStrength.waitFor();
        await inspector.locator("#refmod-create").click();
        await page.locator("#refmod-dialog").waitFor();
        await page.locator("#refmod-close").click();
        await refmodEnabled.uncheck();
        assert.equal(await refmod.inputValue(), "Fixture");
        await refmodStrength.waitFor({ state: "hidden" });
        if (viewport.width === 1440) {
          const deleted = [];
          await page.route("**/api/pruna/refmods/delete", async (route) => {
            const { name } = route.request().postDataJSON();
            deleted.push(name);
            await route.fulfill({ json: { deleted: name } });
          });
          const remove = inspector.locator("#refmod-delete");
          const confirmation = page.locator("#delete-refmod-dialog");
          const cancel = confirmation.getByRole("button", { name: "Cancel", exact: true });
          await refmodEnabled.check();
          await remove.click();
          assert.match(await confirmation.locator("#delete-refmod-name").textContent(), /Fixture/);
          assert.equal(await cancel.evaluate((button) => button === document.activeElement), true);
          await cancel.press("Escape");
          await confirmation.waitFor({ state: "hidden" });
          assert.deepEqual(deleted, []);
          await remove.click();
          await confirmation.locator("#confirm-delete-refmod").click();
          await confirmation.waitFor({ state: "hidden" });
          assert.deepEqual(deleted, ["Fixture"]);
          assert.equal(await refmodEnabled.isChecked(), false);
          await refmod.waitFor({ state: "hidden" });
        }
        await selectImageWorkflow(page, "klein", "image-edit");
        await composer.locator("#source-thumbnail").waitFor();
        assert.equal(await draft.inputValue(), kleinPrompt);
        assert.equal(await composer.locator("#reference-thumbnail").isVisible(), true);
      } else if (hash === "image-2-image") {
        assert.equal(await inspectorTabs.getByRole("tab", { name: "Input", exact: true }).count(), 0);
        const libraryToggle = composer.getByRole("switch", { name: "Use image library", exact: true });
        assert.equal(await libraryToggle.isChecked(), false);
        await libraryToggle.check();
        await composer.getByRole("button", { name: "Use portrait.png", exact: true }).click();
        assert.equal(await inspectorTabs.getByRole("tab", { name: "Character", exact: true }).count(), 0);
        await expectGenerateReady(page);
        const tabs = await inspectorTabs.getByRole("tab").all();
        const first = tabs[0], second = tabs[1], last = tabs.at(-1);
        const pageTop = await page.evaluate(() => scrollY);
        await inspectorContent.evaluate((element) => element.scrollTo({ top: 0, behavior: "instant" }));
        for (const [from, key, to] of [[first, "End", last], [last, "Home", first], [first, "ArrowRight", second], [second, "ArrowLeft", first]]) {
          await from.press(key);
          await expectInspectorTab(await to.getAttribute("data-inspector-target"));
          assert.equal(await to.evaluate((tab) => document.activeElement === tab), true, "Arrow and navigation keys keep focus on a tab");
          assert.equal(await inspectorTabs.locator('[role="tab"][tabindex="0"]:visible').count(), 1);
        }
        assert.equal(new URL(page.url()).hash, "#image-2-image");
        assert.ok(Math.abs(await page.evaluate(() => scrollY) - pageTop) <= 1, "Tab navigation keeps the document scroll position");
        assert.equal(await inspectorContent.evaluate((element) => element.scrollTop), 0, "Showing a tab does not jump to a section");
      } else if (hash === "character") {
        const services = page.locator("#character-services");
        assert.match(await services.locator('[aria-current]:not([aria-current="false"])').textContent(), /Photo Remix\s*Krea 2/);
        await inspector.getByRole("tab", { name: "LoRAs", exact: true }).waitFor();
        const prompt = composer.locator("#prompt");
        assert.equal(await prompt.evaluate((element) => element.required), false);
        const source = composer.locator("#character-composition");
        const character = composer.getByRole("button", { name: "Choose character", exact: true });
        const [characterBounds, promptBounds, sourceBounds] = await Promise.all([character.boundingBox(), prompt.boundingBox(), source.boundingBox()]);
        assert.ok(characterBounds.y < promptBounds.y && promptBounds.y < sourceBounds.y);
        assert.equal(await source.locator("[data-character-slot]").count(), 1);
        assert.match(await character.textContent(), /No character selected/);
        const denoise = inspector.getByRole("slider", { name: "Denoise", exact: true });
        const describe = inspector.getByRole("switch", { name: "Describe image", exact: true });
        const useImage = inspector.getByRole("switch", { name: "Use image in Krea 2", exact: true });
        assert.equal(await describe.isChecked(), false);
        assert.equal(await useImage.isVisible(), false);
        await inspector.getByRole("spinbutton", { name: "Denoise value", exact: true }).fill("0.42");
        assert.equal(await denoise.inputValue(), "0.42");
        await inspector.getByRole("heading", { name: "Canvas", exact: true }).waitFor();
        const resolution = inspector.getByRole("radiogroup", { name: "Output resolution", exact: true });
        const fast = resolution.getByRole("radio", { name: "Fast 0.5 MP", exact: true });
        const balanced = resolution.getByRole("radio", { name: "Balanced 1 MP", exact: true });
        const high = resolution.getByRole("radio", { name: "High 2 MP", exact: true });
        assert.deepEqual(await resolution.getByRole("radio").evaluateAll((radios) => radios.map(({ value }) => value)), ["0.5", "1", "2"]);
        assert.equal(await balanced.isChecked(), true);
        await inspector.getByRole("button", { name: "Sampling", exact: true }).waitFor();
        if (viewport.width === 1366) {
          const photo = { ...image, name: "remix-panorama.png", buffer: makePng(3200, 800) };
          await attach(page, source.getByRole("button", { name: "Choose primary image", exact: true }), photo);
          await source.locator('[aria-busy="false"] [data-character-image]').waitFor();
          await inspector.getByText("2000 × 496 px", { exact: true }).waitFor();
          await fast.check();
          await inspector.getByText("1408 × 352 px", { exact: true }).waitFor();
          assert.equal(await composer.locator("#generate").isDisabled(), true, "The primary image and a legacy LoRA are insufficient without a saved character");

          const editor = page.locator("#character-profile-dialog");
          const profileName = page.locator("#character-profile-name");
          const cover = page.locator("#character-profile-cover");
          const profileTab = editor.locator('[data-character-editor-tab="profile"]');
          const traitsTab = editor.locator('[data-character-editor-tab="traits"]');
          const trait = editor.locator("#character-trait-input");
          const trigger = editor.locator("#character-trigger-word");
          await page.locator("#character-profile-create").click();
          await editor.locator("#character-profile-cover-file").setInputFiles(image);
          const cropPreview = editor.locator("#character-profile-cover-preview");
          const zoom = editor.getByRole("slider", { name: "Zoom", exact: true });
          await cropPreview.waitFor();
          await zoom.press("End");
          assert.equal(await zoom.inputValue(), "3");
          const cropBounds = await cropPreview.boundingBox();
          const center = { x: cropBounds.x + cropBounds.width / 2, y: cropBounds.y + cropBounds.height / 2 };
          await page.mouse.move(center.x, center.y);
          await page.mouse.down();
          await page.mouse.move(center.x + 25, center.y + 12);
          await page.mouse.up();
          await profileTab.press("ArrowRight");
          assert.equal(await traitsTab.getAttribute("aria-selected"), "true");
          await trait.fill("Long hair");
          await trait.press("Enter");
          await trait.fill("Black hair");
          await editor.locator("#character-trait-add").click();
          await editor.getByRole("button", { name: "Create character", exact: true }).click();
          assert.equal(await profileTab.getAttribute("aria-selected"), "true", "An incomplete profile is revealed when saving from Traits");
          await editor.getByRole("textbox", { name: "Name", exact: true }).fill("Studio character");
          const loras = editor.getByRole("button", { name: "Character LoRA", exact: true });
          await loras.click();
          const loraSearch = page.getByRole("searchbox", { name: "Search LoRAs", exact: true });
          await loraSearch.fill("nested/other");
          const lora = "KREA/nested/other.safetensors";
          await page.getByRole("button", { name: lora, exact: true }).click();
          await loras.click();
          await loraSearch.fill("no-results-fixture");
          await page.getByText("No matching LoRAs.", { exact: true }).waitFor();
          await page.click('[data-close="lora-dialog"]');
          assert.equal(await loras.getAttribute("title"), lora);
          await trigger.fill("remix_face");
          await editor.getByRole("slider", { name: "LoRA weight", exact: true }).press("ArrowLeft");
          assert.equal(await editor.getByRole("spinbutton", { name: "LoRA weight value", exact: true }).inputValue(), "0.95");
          await traitsTab.click();
          await editor.getByRole("button", { name: "Remove Black hair", exact: true }).waitFor();
          await editor.getByRole("button", { name: "Create character", exact: true }).click();
          await editor.waitFor({ state: "hidden" });
          assert.equal(await profileName.textContent(), "Studio character");
          assert.match(await cover.getAttribute("src"), /^data:image\/jpeg;base64,/);
          const { profiles: [framed] } = await (await page.request.get(`${origin}/api/character/profiles`)).json();
          assert.equal(framed.coverCrop.zoom, 3);
          assert.ok(framed.coverCrop.x < .5 && framed.coverCrop.y < .5);
          assert.match(framed.coverSource, /^data:image\/jpeg;base64,/);
          assert.deepEqual(framed.traits, ["Long hair", "Black hair"]);
          assert.equal(framed.triggerWord, "remix_face");

          await character.click();
          const picker = page.locator("#character-picker-dialog");
          const savedCard = picker.getByRole("button", { name: /Studio character/ });
          assert.equal(await savedCard.getAttribute("aria-pressed"), "true");
          await savedCard.locator("img").waitFor();
          await picker.getByRole("button", { name: "Cancel", exact: true }).click();
          assert.equal(await profileName.textContent(), "Studio character");
          await character.click();
          await savedCard.click();
          await page.locator("#character-profile-edit").click();
          await cropPreview.waitFor();
          assert.equal(await zoom.inputValue(), "3");
          assert.equal(await trigger.inputValue(), "remix_face");
          await page.mouse.move(center.x, center.y);
          await page.mouse.down();
          await page.mouse.move(8, 8);
          await page.mouse.up();
          assert.equal(await editor.isVisible(), true, "Releasing a cover drag outside does not dismiss the editor");
          await page.mouse.click(8, 8);
          await editor.waitFor({ state: "hidden" });
          await page.locator("#character-profile-edit").click();
          await cropPreview.waitFor();
          await editor.getByRole("textbox", { name: "Name", exact: true }).fill("Edited character");
          const weight = editor.getByRole("spinbutton", { name: "LoRA weight value", exact: true });
          assert.equal(await weight.getAttribute("min"), "0.4");
          assert.equal(await weight.getAttribute("max"), "1");
          await weight.fill("0.55");
          await traitsTab.click();
          await editor.getByRole("button", { name: "Remove Black hair", exact: true }).click();
          await trait.fill("Green eyes");
          await editor.getByRole("button", { name: "Save changes", exact: true }).click();
          await editor.waitFor({ state: "hidden" });
          const remixLora = "KREA/studio-portrait.safetensors";
          await addCharacterLora(page, inspector, remixLora);
          await saveCharacterLoraPreset(page, inspector, "Remix fixture");

          await page.reload();
          await expectGenerateReady(page);
          await openInspector("loras");
          assert.equal(await inspector.getByRole("slider", { name: "Model strength of studio-portrait", exact: true }).inputValue(), "0.95");
          assert.equal(await inspector.getByRole("combobox", { name: "LoRA preset", exact: true }).inputValue(), "Remix fixture");
          await openInspector("settings");
          assert.equal(await fast.isChecked(), true);
          await inspector.getByText("1408 × 352 px", { exact: true }).waitFor();
          assert.equal(await denoise.inputValue(), "0.42");
          assert.equal(await prompt.inputValue(), "");
          assert.equal(await profileName.textContent(), "Edited character");
          await cover.waitFor();
          await openInspector("advanced");
          const baseModel = inspector.locator("#model");
          await baseModel.selectOption("KREA 2/nested/other.safetensors");
          await openInspector("settings");
          const beforeDirect = visionRequests;
          const { id } = await submitGeneration(page);
          const graph = mock.jobs.get(id).graph;
          assert.equal(visionRequests, beforeDirect);
          assert.equal(graph.character_describe, undefined);
          assert.equal(graph["19:1"].inputs.unet_name, "KREA 2/nested/other.safetensors");
          assert.equal(graph["2"].inputs.denoise, 0.42);
          assert.equal(graph["6"].inputs.text, "remix_face, Long hair, Green eyes", "A blank prompt uses the character trigger and saved Traits");
          assert.equal(graph["55"].inputs.lora_1.lora, lora);
          assert.equal(graph["55"].inputs.lora_1.strength, 0.55);
          assert.equal(graph["55"].inputs.lora_2.lora, remixLora);
          assert.equal(graph["55"].inputs.lora_2.strength, 0.95);
          assert.deepEqual(Object.values(graph).filter((node) => node.class_type === "LoadImage"), [graph.source]);
          const fastUpload = pngAsset(mock.uploads.get(graph.source.inputs.image), 1);
          assert.deepEqual([fastUpload.width, fastUpload.height], [1408, 352]);
          assert.deepEqual(graph.encode.inputs.pixels, ["source", 0]);
          const row = queue.locator(`#queue-${id}`);
          await row.getByRole("button", { name: /Cancel job/ }).click();
          await row.waitFor({ state: "detached" });
          await high.check();
          await inspector.getByText("2048 × 512 px", { exact: true }).waitFor();
          visionOffline = true;
          await describe.check();
          await inspector.getByText(/Start the LM Studio Local Server/).waitFor();
          assert.equal(await composer.locator("#generate").isDisabled(), true);
          visionOffline = false;
          await inspector.getByRole("button", { name: "Refresh vision models", exact: true }).click();
          const vision = inspector.getByRole("combobox", { name: "Vision model", exact: true });
          await inspector.locator("#character-vision-model:enabled").waitFor();
          assert.deepEqual(await vision.locator("option").evaluateAll((options) => options.map((option) => option.value)), ["", visionModel]);
          await vision.selectOption(visionModel);
          const clothing = inspector.getByRole("switch", { name: "Clothing", exact: true });
          const pose = inspector.getByRole("switch", { name: "Pose", exact: true });
          const environment = inspector.getByRole("switch", { name: "Environment", exact: true });
          const appearance = inspector.getByRole("switch", { name: "Appearance", exact: true });
          assert.equal(await clothing.isChecked(), true);
          assert.equal(await pose.isChecked(), true);
          assert.equal(await environment.isChecked(), true);
          assert.equal(await appearance.isChecked(), false);
          await clothing.uncheck();
          await environment.uncheck();
          assert.equal(await useImage.isChecked(), true);
          assert.equal(await denoise.isVisible(), true);
          await useImage.uncheck();
          await prompt.fill("On a rocky beach at sunset. Make the jacket navy.");
          await denoise.waitFor({ state: "hidden" });
          await page.reload();
          await expectGenerateReady(page);
          assert.equal(await high.isChecked(), true);
          assert.equal(await describe.isChecked(), true);
          assert.equal(await useImage.isChecked(), false);
          assert.equal(await vision.inputValue(), visionModel);
          assert.equal(await clothing.isChecked(), false);
          assert.equal(await environment.isChecked(), false);
          assert.equal(await denoise.isVisible(), false);
          const uploads = () => mock.calls.filter(({ path }) => path === "/upload/image").length;
          const uploadsBeforeText = uploads();
          const { id: textId } = await submitGeneration(page);
          const textGraph = mock.jobs.get(textId).graph;
          assert.equal(uploads(), uploadsBeforeText + 1, "The vision model receives the primary image");
          assert.equal(textGraph.source.class_type, "LoadImage");
          assert.equal(textGraph.encode, undefined);
          assert.deepEqual(textGraph["2"].inputs.latent_image, ["19:10", 0]);
          assert.equal(textGraph["2"].inputs.denoise, 1);
          assert.deepEqual(textGraph["19:10"].inputs, { width: 2048, height: 512, batch_size: 1 });
          const highUpload = pngAsset(mock.uploads.get(textGraph.source.inputs.image), 1);
          assert.deepEqual([highUpload.width, highUpload.height], [2048, 512]);
          const description = textGraph.character_describe;
          assert.equal(description.class_type, "ArcshiftVideoEnhance");
          assert.equal(description.inputs.model, visionModel);
          assert.deepEqual(description.inputs.image, ["source", 0]);
          assert.match(description.inputs.prompt, /On a rocky beach at sunset\. Make the jacket navy\./);
          const [triggerNode] = textGraph["6"].inputs.text;
          assert.equal(textGraph[triggerNode].class_type, "StringConcatenate");
          assert.equal(textGraph[triggerNode].inputs.string_a, "remix_face, On a rocky beach at sunset. Make the jacket navy.");
          assert.deepEqual(textGraph[triggerNode].inputs.string_b, ["character_describe", 0]);
          const textRow = queue.locator(`#queue-${textId}`);
          await textRow.getByRole("button", { name: /Cancel job/ }).click();
          await textRow.waitFor({ state: "detached" });
          await describe.uncheck();
          assert.equal(await denoise.inputValue(), "0.42");
          assert.equal(await denoise.isVisible(), true);
          await describe.check();
          assert.equal(await useImage.isChecked(), false, "Describe image restores its previous mode");
          await useImage.check();
          await prompt.fill("");
          await expectGenerateReady(page);
          const { id: visionImageId } = await submitGeneration(page);
          const imageWithTraits = mock.jobs.get(visionImageId).graph;
          assert.equal(await appearance.isChecked(), false);
          assert.deepEqual(imageWithTraits["2"].inputs.latent_image, ["encode", 0]);
          assert.equal(imageWithTraits["2"].inputs.denoise, 0.42);
          assert.equal(imageWithTraits.character_prompt.inputs.string_a, "remix_face, Long hair, Green eyes");
          assert.deepEqual(imageWithTraits.character_prompt.inputs.string_b, ["character_describe", 0]);
          assert.deepEqual(imageWithTraits["6"].inputs.text, ["character_prompt", 0]);
          const visionImageRow = queue.locator(`#queue-${visionImageId}`);
          await visionImageRow.getByRole("button", { name: /Cancel job/ }).click();
          await visionImageRow.waitFor({ state: "detached" });
          await openInspector("advanced");
          const savedCharacter = async () => {
            const response = await page.request.get(origin + "/api/workspace/state");
            assert.ok(response.ok());
            return (await response.json())["workflow-studio.character.settings"].characterProfileId;
          };
          const selectedProfile = await savedCharacter();
          const negativePrompt = inspector.getByRole("textbox", { name: "Negative prompt", exact: true });
          await negativePrompt.fill("studio lighting");
          await inspector.locator("#reset-settings").click();
          assert.ok(selectedProfile);
          assert.equal(await savedCharacter(), selectedProfile);
          assert.equal(await baseModel.inputValue(), DEFAULTS.model);
          assert.equal(await negativePrompt.inputValue(), "");
          await openInspector("settings");
          assert.equal(await balanced.isChecked(), true);
          await page.locator("#character-profile-edit").click();
          await traitsTab.click();
          await editor.getByRole("button", { name: "Remove Green eyes", exact: true }).waitFor();
          assert.equal(await editor.getByRole("button", { name: "Remove Black hair", exact: true }).count(), 0);
          await editor.locator("#character-profile-delete").click();
          await page.locator("#character-profile-delete-confirm").click();
          await editor.waitFor({ state: "hidden" });
          assert.equal(await profileName.textContent(), "No character selected");
          assert.equal(await composer.locator("#generate").isDisabled(), true);
          await character.click();
          await picker.getByText("No saved characters yet.").waitFor();
          await picker.getByRole("button", { name: "Close character library", exact: true }).click();
        }
        await checkCharacterSwap(page, composer, inspector, queue, viewport);
      } else if (hash === "video-generation") {
        await openInspector("input");
        await inspector.locator("#video-image-pick").waitFor();
        if (viewport.width === 1366) {
          const picker = await inspector.locator("#video-image-pick").boundingBox();
          const area = await inspectorContent.boundingBox();
          assert.ok(picker.y + picker.height <= area.y + area.height + 1, "The first-frame picker fits in the inspector at 1366 × 768");
        }
        const videoMode = inspector.locator("fieldset#video-mode");
        const imageMode = videoMode.locator('input[value="i2va"]');
        const textMode = videoMode.locator('input[value="t2va"]');
        assert.equal(await imageMode.isChecked(), true);
        await imageMode.press("ArrowRight");
        assert.equal(await textMode.isChecked(), true);
        assert.equal(await textMode.evaluate((input) => document.activeElement === input), true);
        await inspector.locator("#video-image-pick").waitFor({ state: "hidden" });
        await expectGenerateReady(page);
      } else if (hash === "video-edit") {
        assert.ok(await page.isVisible("#generate-shortcut-hint"));
        assert.deepEqual(await page.locator("#ve-mode option").allTextContents(), ["Character Swap", "Object Edit", "Remove", "Background", "From Picture"]);
        assert.ok(await page.isHidden("#ve-detail"));
        await page.selectOption("#ve-mode", "change");
        assert.ok(await page.isChecked("#ve-detail-enabled"));
        assert.ok(await page.isVisible("#ve-faces") && await page.isVisible("#ve-upscale"));
        await page.fill("#ve-margin-range", "25");
        assert.equal(await page.inputValue('#ve-margin input[type="number"]'), "25");
        await page.uncheck("#ve-detail-enabled");
        assert.ok(await page.isHidden("#ve-faces") && await page.isHidden("#ve-upscale"));
        await page.check("#ve-detail-enabled");
        await page.selectOption("#ve-mode", "remove");
        assert.ok(await page.isHidden("#ve-detail"));
        assert.equal(await page.inputValue("#ve-margin-range"), "20");
        await page.fill("#ve-target", "car");
        await page.fill("#ve-prompt", "road");
        await page.selectOption("#ve-mode", "background");
        assert.equal(await page.inputValue("#ve-target"), "");
        assert.equal(await page.inputValue("#ve-prompt"), "");
        await page.selectOption("#ve-mode", "remove");
        assert.equal(await page.inputValue("#ve-target"), "car");
        assert.equal(await page.inputValue("#ve-prompt"), "road");
      } else if (hash === "post-processing") {
        assert.ok(await page.isVisible("#generate-shortcut-hint"));
        assert.equal(await page.locator("#prompt").isVisible(), false);
        await composer.getByRole("heading", { name: "Input", exact: true }).waitFor();
        await inspector.getByRole("heading", { name: "Settings", exact: true }).waitFor();
        const picker = composer.locator("#post-pick");
        await picker.waitFor();
        await composer.getByRole("radio", { name: "Image", exact: true }).waitFor();
        await composer.getByRole("radio", { name: "Video", exact: true }).waitFor();
        await inspector.locator('[data-setting="post.effects.upscale"]').check();
        await inspector.getByRole("switch", { name: "Randomize seed", exact: true }).waitFor();
        await attach(page, picker);
        await expectGenerateReady(page);
        const source = composer.locator("#post-source-image");
        await source.waitFor();
        const media = await source.boundingBox(), input = await composer.boundingBox();
        assert.ok(media.height >= 120 && media.y + media.height <= input.y + input.height, "The attached source fits in the Input column");
        assert.match(await composer.locator("#post-source-info").textContent(), /layout-fixture\.png/);
        if (process.env.STUDIO_QA_ARTIFACTS) await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, `post-source-${viewport.width}.png`), animations: "disabled" });
        await inspector.locator('[data-setting="post.effects.finish"]').check();
        await inspector.getByRole("switch", { name: "Randomize Finish seed", exact: true }).waitFor();
        await inspector.locator('[data-setting="post.effects.colors"]').check();
        await inspector.locator("#post-exposure").waitFor();
        assert.equal(await composer.locator("#post-source-image").isVisible(), true);
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${label} overflows at ${viewport.width}px`);
    }
    if (viewport.width === 1366) {
      let requests = 0;
      await page.route("**/api/shutdown", (route) => {
        requests++;
        return route.fulfill(requests === 1
          ? { status: 500, json: { error: "Could not stop the simulated service." } }
          : { json: { ok: true, comfy: "stopped" } });
      });
      const shutdown = page.locator("#shutdown");
      const confirmation = page.locator("#shutdown-dialog");
      const cancel = confirmation.getByRole("button", { name: "Cancel" });
      await shutdown.click();
      await confirmation.waitFor();
      assert.equal(await cancel.evaluate((button) => button === document.activeElement), true);
      await cancel.press("Escape");
      await confirmation.waitFor({ state: "hidden" });
      await shutdown.click();
      await cancel.click();
      assert.equal(requests, 0, "Opening or canceling the dialog cannot stop the services");
      await shutdown.click();
      const confirm = confirmation.getByRole("button", { name: "Shut down", exact: true });
      await confirm.click();
      await confirmation.getByRole("alert").waitFor();
      assert.equal(requests, 1);
      await confirm.click();
      await confirmation.getByRole("heading", { name: "Arcshift and ComfyUI are shut down" }).waitFor();
      assert.equal(requests, 2);
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  for (const [oldHash, mode, newHash] of [["minimax-h3-image", "edit", "image-edit-h3"], ["pruna-h3", "t2i", "image-generation-h3"]]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const prompt = `Legacy H3 ${mode} draft.`;
    await freshWorkspace({ "workflow-studio.pruna.settings": { mode, prompt, refmod: "Fixture" } });
    await page.goto(`${origin}/#${oldHash}`);
    await page.waitForURL(`**/#${newHash}`);
    await page.locator("#startup-cover").waitFor({ state: "hidden" });
    assert.equal(new URL(page.url()).hash, `#${newHash}`);
    await page.locator("#prompt:not([disabled])").waitFor();
    assert.equal(await page.locator("#workflow-select").inputValue(), "h3-image");
    assert.equal(await page.locator("#prompt").inputValue(), prompt);
    await page.locator("#inspector-tab-refmod").click();
    assert.equal(await page.locator("#pruna-refmod-enabled").isChecked(), true);
    assert.equal(await page.locator("#pruna-refmod").inputValue(), "Fixture");
    await context.close();
  }
  await freshWorkspace();
  const approvalContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const approvalPage = await approvalContext.newPage();
  await approvalPage.goto(origin);
  await approvalPage.waitForLoadState("networkidle");
  const autoApprove = approvalPage.getByRole("switch", { name: "Auto approve", exact: true });
  const navigate = async (label) => {
    await approvalPage.getByRole("link", { name: label, exact: true }).click();
    await approvalPage.getByRole("heading", { level: 1, name: label, exact: true }).waitFor();
    await approvalPage.locator("#generation-form:not([inert])").waitFor();
  };
  assert.equal(await autoApprove.isChecked(), false);
  await autoApprove.press("Space");
  assert.equal(await autoApprove.isChecked(), true);
  await selectImageWorkflow(approvalPage, "h3-image", "image-generation-h3");
  assert.equal(await autoApprove.isChecked(), true);
  await approvalPage.locator("#prompt").fill("Automatically saved image fixture.");
  const request = approvalPage.waitForRequest((call) => call.url().endsWith("/api/generate") && call.method() === "POST");
  const { id } = await submitGeneration(approvalPage);
  assert.equal((await request).postDataJSON().autoApprove, true);
  assert.equal(mock.jobs.get(id).graph.pruna_conditioning.class_type, "MiniMaxH3ImageConditioning");
  await navigate("Video Generation");
  await autoApprove.waitFor();
  assert.equal(await autoApprove.isChecked(), true);
  await autoApprove.uncheck();
  mock.jobs.get(id).status = "approval";
  await approvalPage.waitForFunction(() => document.querySelector("#preview-badge").textContent === "SAVED");
  assert.equal(mock.jobs.get(id).status, "saved");
  assert.equal(await approvalPage.locator(".preview-heading h2").textContent(), "Preview");
  await approvalPage.locator("#preview-media-info").waitFor();
  assert.match(await approvalPage.locator("#preview-media-info").textContent(), /^\d+ × \d+$/);
  await navigate("Image Edit");
  assert.equal(await autoApprove.isChecked(), false);
  await autoApprove.check();
  await selectImageWorkflow(approvalPage, "h3-image", "image-edit-h3");
  assert.equal(await autoApprove.isChecked(), true);
  await navigate("Image 2 Image");
  assert.equal(await autoApprove.isChecked(), true);
  await navigate("Video Generation");
  await autoApprove.waitFor();
  assert.equal(await autoApprove.isChecked(), true);
  await approvalPage.locator("#inspector-tab-input").click();
  await approvalPage.locator('#video-mode input[value="t2va"]').check();
  await approvalPage.locator("#prompt").fill("Automatically saved video fixture.");
  const { id: videoId } = await submitGeneration(approvalPage);
  const videoJob = mock.jobs.get(videoId);
  assert.equal(videoJob.graph["47"].class_type, "ArcshiftVideoApproval");
  videoJob.status = "approval";
  const videoRow = approvalPage.locator(`#queue-${videoId}`);
  await videoRow.waitFor({ state: "detached" });
  assert.equal(videoJob.status, "saved");
  await autoApprove.uncheck();
  const manual = await submitGeneration(approvalPage);
  mock.jobs.get(manual.id).status = "approval";
  const manualRow = approvalPage.locator("#queue-" + manual.id);
  await manualRow.getByText("Needs review", { exact: true }).waitFor();
  await manualRow.locator(".queue-cancel").click();
  await manualRow.waitFor({ state: "detached" });
  await autoApprove.check();
  await navigate("Post Processing");
  assert.equal(await autoApprove.isChecked(), true);
  await approvalPage.getByRole("radio", { name: "Video", exact: true }).check();
  await autoApprove.waitFor();
  assert.equal(await autoApprove.isChecked(), true);
  await approvalPage.getByRole("radio", { name: "Image", exact: true }).check();
  assert.equal(await autoApprove.isChecked(), true);
  await approvalPage.reload();
  await approvalPage.locator("#startup-cover").waitFor({ state: "hidden" });
  await approvalPage.locator("#generation-form:not([inert])").waitFor();
  assert.equal(await autoApprove.isChecked(), true);
  await navigate("Image Generation");
  assert.equal(await autoApprove.isChecked(), true);
  await selectImageWorkflow(approvalPage, "krea2", "image-generation");
  assert.equal(await autoApprove.isChecked(), true);
  await approvalContext.close();
  console.log("Visual browser smoke passed: seven task tabs, four image workflow variants, desktop layout, drafts, shared source, Character profiles, queue, approvals, and legacy routes.");
} finally {
  await browser?.close();
  app?.close(); app?.closeAllConnections();
  for (const socket of mock.sockets) socket.destroy();
  mock.server.close(); mock.server.closeAllConnections();
  visionService.close(); visionService.closeAllConnections();
  await library.cleanup();
}
