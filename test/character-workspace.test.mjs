import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildCharacterPrompt, CHARACTER_CLASSES, CHARACTER_DEFAULTS } from "../character-workspace.mjs";
import { createApp } from "../server.mjs";
import { VIDEO_ENHANCE_NODE } from "../video.mjs";
import { CATALOG, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const profile = (extra = {}) => ({ ...structuredClone(CHARACTER_DEFAULTS), ...extra });
const kreaLoras = CATALOG.loras.filter((name) => /^KREA[\\/]/i.test(name));
const catalog = { ...CATALOG, loras: kreaLoras, nodes: [...CATALOG.nodes, ...CHARACTER_CLASSES] };
const source = { name: `workflow-studio-${"a".repeat(64)}.png`, width: 640, height: 480 };
const character = { name: "Outdoor portrait", lora: kreaLoras[0], weight: 0.8, cover: null };

test("Photo Remix uses a source latent, selected character and optional prompt", () => {
  assert.throws(() => buildCharacterPrompt(profile({ characterLora: character.lora }), catalog, source), /Select a saved character/);
  const { prompt: blank } = buildCharacterPrompt(profile({ loras: undefined }), catalog, source, character);
  assert.equal(blank["6"].inputs.text, "");
  assert.equal(blank["55"].inputs.lora_1.lora, character.lora);
  assert.deepEqual(blank["2"].inputs.latent_image, ["encode", 0]);
  assert.deepEqual(blank.encode.inputs.pixels, ["source", 0]);
  assert.equal(blank.resize, undefined);
  assert.equal(blank.character_output_size, undefined);
  assert.equal(blank["19:10"], undefined);
  assert.equal(blank["47"].class_type, "ArcshiftImageApproval");
  const { prompt: imageGraph } = buildCharacterPrompt(profile({ useImageInKrea: false }), catalog, source, character);
  assert.deepEqual(imageGraph["2"].inputs.latent_image, ["encode", 0]);

  const settings = profile({ prompt: "Evening portrait outside", denoise: 0.43 });
  const { prompt: graph } = buildCharacterPrompt(settings, catalog, source, character);
  assert.equal(graph["6"].inputs.text, settings.prompt);
  assert.deepEqual(graph["55"].inputs.lora_1, { on: true, lora: character.lora, strength: character.weight, strengthTwo: null });
  assert.equal(graph["55"].inputs.lora_2, undefined);
  assert.equal(graph["2"].inputs.denoise, settings.denoise);
  assert.throws(() => buildCharacterPrompt(profile(), catalog, source, { ...character, lora: "H3/other.safetensors" }), /Character LoRA/);
  for (const weight of [0.39, 1.01]) {
    assert.throws(() => buildCharacterPrompt(profile(), catalog, source, { ...character, weight }), /Character LoRA weight/);
  }
});

test("Photo Remix applies optional LoRAs after the character's LoRA", () => {
  const name = "KREA/nested/other.safetensors";
  const extra = { name, enabled: true, strength: 0.6, strengthClip: 0.45 };
  const disabled = { name: "uninstalled.safetensors", enabled: false, strength: 1 };
  const { prompt } = buildCharacterPrompt(profile({ loras: [extra, disabled] }), catalog, source, character);
  assert.deepEqual(prompt["55"].inputs.lora_1, { on: true, lora: character.lora, strength: character.weight, strengthTwo: null });
  assert.deepEqual(prompt["55"].inputs.lora_2, { on: true, lora: name, strength: 0.6, strengthTwo: 0.45 });
  assert.deepEqual(prompt["55"].inputs.lora_3, { on: false, lora: disabled.name, strength: 1, strengthTwo: null });
  assert.throws(() => buildCharacterPrompt(profile({ loras: [{ ...disabled, enabled: true }] }), catalog, source, character), /not available in ComfyUI/);
  assert.throws(() => buildCharacterPrompt(profile({ loras: Array(64).fill(extra) }), catalog, source, character), /up to 63 additional LoRAs/);
});

test("Photo Remix caps oversized sources in both Krea modes", () => {
  const panorama = { ...source, width: 3200, height: 800 };
  const vision = { models: ["photo-vl"], optionNames: [], temperatureSupported: false };
  const visionCatalog = { ...catalog, nodes: [...catalog.nodes, VIDEO_ENHANCE_NODE] };
  for (const [photoRemixMP, width, height] of [["0.5", 1408, 352], [undefined, 2000, 496], ["2", 2048, 512]]) {
    const size = { width, height };
    const imageSettings = profile({ photoRemixMP });
    const textSettings = profile({ photoRemixMP, describeImage: true, useImageInKrea: false });
    const { prompt: imageGraph } = buildCharacterPrompt(imageSettings, catalog, panorama, character);
    const { prompt: textGraph } = buildCharacterPrompt(textSettings, visionCatalog, panorama, character, vision);
    assert.deepEqual(imageGraph.resize.inputs, { image: ["source", 0], ...size, upscale_method: "area", crop: "disabled" });
    assert.deepEqual(imageGraph.encode.inputs.pixels, ["resize", 0]);
    assert.deepEqual(textGraph.resize.inputs, imageGraph.resize.inputs);
    assert.deepEqual(textGraph.character_describe.inputs.image, ["resize", 0]);
    assert.deepEqual(textGraph["19:10"].inputs, { ...size, batch_size: 1 });
    assert.equal(imageGraph.character_output_size, undefined);
    assert.equal(textGraph.character_output_size, undefined);
  }
  assert.throws(() => buildCharacterPrompt(profile({ photoRemixMP: "16" }), catalog, panorama, character), /Output resolution/);
});

test("Photo Remix describes only enabled photo details in either Krea mode", () => {
  const vision = { models: ["photo-vl"], optionNames: ["ip", "port", "max_tokens", "seed", "draft_model"], temperatureSupported: true };
  const visionCatalog = { ...catalog, nodes: [...catalog.nodes, VIDEO_ENHANCE_NODE, "StringConcatenate"] };
  const saved = { ...character, triggerWord: "ff_remix", traits: ["Green eyes", "black hair"] };
  for (const useImageInKrea of [false, true]) {
    const settings = profile({ describeImage: true, useImageInKrea, describeClothing: false, denoise: 0.2 });
    const { prompt: graph } = buildCharacterPrompt(settings, visionCatalog, { ...source, width: 323, height: 485 }, saved, vision);
    assert.deepEqual(graph["2"].inputs.latent_image, useImageInKrea ? ["encode", 0] : ["19:10", 0]);
    assert.equal(graph["2"].inputs.denoise, useImageInKrea ? 0.2 : 1);
    assert.equal(graph.source.inputs.image, source.name);
    assert.equal(graph.character_describe.class_type, VIDEO_ENHANCE_NODE);
    const description = graph.character_describe.inputs;
    assert.deepEqual(description.image, ["source", 0]);
    assert.equal(description.model, "photo-vl");
    assert.equal(description.temperature, CHARACTER_DEFAULTS.lm.temperature);
    assert.equal(description.max_tokens, CHARACTER_DEFAULTS.lm.maxTokens);
    assert.equal(description.seed, undefined, "Random vision requests use LM Studio's native API");
    assert.match(description.prompt, /Saved character traits: Green eyes, black hair/);
    assert.match(description.system_prompt, /Enabled photo details: pose, gesture, gaze and framing; environment \(location, surroundings, time of day, weather and lighting\)/);
    assert.match(description.system_prompt, /Excluded photo details: clothing and accessories; visible non-identifying appearance/);
    assert.match(description.system_prompt, /Omit that trigger from the response/);
    assert.match(description.system_prompt, /saved character traits are fixed constraints.*override incompatible reference details even in enabled photo categories/);
    assert.deepEqual(graph.character_prompt.inputs, { string_a: "ff_remix, Green eyes, black hair", string_b: ["character_describe", 0], delimiter: ", " });
    assert.deepEqual(graph["6"].inputs.text, ["character_prompt", 0]);
    assert.deepEqual(graph.character_output_size.inputs, { image: ["3", 0], width: 323, height: 485, upscale_method: "lanczos", crop: "disabled" });
    assert.deepEqual(graph["47"].inputs.images, ["character_output_size", 0]);
    assert.equal(graph["36"], undefined);
    if (!useImageInKrea) {
      assert.deepEqual(graph["19:10"].inputs, { width: 320, height: 480, batch_size: 1 });
      assert.ok(Object.values(graph).every(({ class_type }) => class_type !== "VAEEncode"));
    }
  }
  for (const lm of [{ randomSeed: false, seed: 42 }, { draftModel: "draft" }]) {
    const graph = buildCharacterPrompt(profile({ describeImage: true, lm }), visionCatalog, source, saved, vision).prompt;
    assert.ok(Number.isSafeInteger(graph.character_describe.inputs.seed));
    if (lm.draftModel) assert.equal(graph.character_describe.inputs.draft_model, lm.draftModel);
    else assert.equal(graph.character_describe.inputs.seed, lm.seed);
  }
  const direction = "Move the indoor portrait outdoors to a cafe terrace in bright daylight, keeping the blue jacket.";
  for (const describeBackground of [false, true]) {
    const settings = profile({ describeImage: true, describeAppearance: true, describeBackground, prompt: direction });
    const { prompt } = buildCharacterPrompt(settings, visionCatalog, source, { ...character, traits: saved.traits }, vision);
    const { prompt: written, system_prompt: system } = prompt.character_describe.inputs;
    assert.equal(written, `Written direction:\n${direction}`);
    assert.match(system, /start the prompt with the explicitly requested environment/);
    assert.match(system, /Replace the source location and every incompatible surrounding detail, time of day, weather or lighting cue, even when Environment is enabled/);
    assert.match(system, /When Environment is disabled, use only environment details from the written direction or the applicable saved traits/);
    const scope = describeBackground ? "Enabled" : "Excluded";
    assert.match(system, new RegExp(`${scope} photo details: [^\\n]*environment`));
    assert.match(system, /Enabled photo details: .*visible non-identifying appearance/);
    assert.deepEqual(prompt.character_prompt.inputs, { string_a: direction, string_b: ["character_describe", 0], delimiter: "\n\n" });
    assert.deepEqual(prompt["6"].inputs.text, ["character_prompt", 0]);
  }

  const environment = "On a rocky beach at sunset. Make the jacket navy.";
  for (const [prompt, prefix] of [[environment, `ff_remix, ${environment}`], [`FF_REMIX, ${environment}`, `FF_REMIX, ${environment}`]]) {
    const graph = buildCharacterPrompt(profile({ describeImage: true, prompt }), visionCatalog, source, saved, vision).prompt;
    assert.deepEqual(graph.character_prompt.inputs, { string_a: prefix, string_b: ["character_describe", 0], delimiter: "\n\n" });
    assert.deepEqual(graph["6"].inputs.text, ["character_prompt", 0]);
  }
  const blank = buildCharacterPrompt(profile({ describeImage: true }), visionCatalog, source, character, vision).prompt;
  assert.equal(blank.character_prompt, undefined);
  assert.deepEqual(blank["6"].inputs.text, ["character_describe", 0]);
  const traitsOnly = buildCharacterPrompt(profile({ describeImage: true, describeAppearance: true }), visionCatalog, source,
    { ...character, traits: ["black hair"] }, vision).prompt;
  assert.match(traitsOnly.character_describe.inputs.system_prompt, /omit the competing source color/);
  assert.deepEqual(traitsOnly.character_prompt.inputs, { string_a: "black hair", string_b: ["character_describe", 0], delimiter: ", " });
  assert.deepEqual(traitsOnly["6"].inputs.text, ["character_prompt", 0]);
});

test("Photo Remix includes the saved trigger once as a complete term or phrase", () => {
  const triggerWord = "nov\u00e1+2 blue";
  const traits = ["Brown hair", "Green eyes"];
  const tests = [
    ["Evening portrait outside", `${triggerWord}, Evening portrait outside`],
    ["Evening with NOV\u00c1+2   BLUE outside", "Evening with NOV\u00c1+2   BLUE outside"],
    ["Evening with NOV\u00c1+2 blueberry", `${triggerWord}, Evening with NOV\u00c1+2 blueberry`],
    ["Evening with super_nov\u00e1+2 blue", `${triggerWord}, Evening with super_nov\u00e1+2 blue`],
  ];
  for (const [direction, expected] of tests) {
    const { prompt } = buildCharacterPrompt(profile({ prompt: direction }), catalog, source, { ...character, triggerWord, traits });
    assert.equal(prompt["6"].inputs.text, expected);
  }
});

test("Photo Remix uses the saved trigger and traits in order only when the prompt is blank", () => {
  const tests = [
    [{ triggerWord: "ff_remix", traits: ["Green eyes", "Brown hair"] }, "ff_remix, Green eyes, Brown hair"],
    [{ traits: ["Green eyes", "Brown hair"] }, "Green eyes, Brown hair"],
    [{ triggerWord: "ff_remix" }, "ff_remix"],
    [{}, ""],
  ];
  for (const direction of [undefined, "", " \t\n"]) {
    for (const [details, expected] of tests) {
      const { prompt } = buildCharacterPrompt(profile({ prompt: direction }), catalog, source, { ...character, ...details });
      assert.equal(prompt["6"].inputs.text, expected);
    }
  }
  const { prompt } = buildCharacterPrompt(profile({ prompt: "Evening portrait outside" }), catalog, source, { ...character, traits: ["Green eyes"] });
  assert.equal(prompt["6"].inputs.text, "Evening portrait outside");
});

test("Photo Remix requires a saved character and a primary image, preserving the original dimensions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "workflow-studio-photo-remix-"));
  const characterProfilesFile = join(directory, "characters.json");
  const setupProgressFile = join(directory, "onboarding.json");
  await writeFile(setupProgressFile, JSON.stringify({
    stage: "complete", loraFolders: { global: false, folders: { krea2: "KREA/nested" } },
  }));
  let modelCalls = 0;
  const lmStudio = createServer((request, response) => {
    assert.equal(request.url, "/api/v1/models");
    modelCalls++;
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ models: [
      { type: "llm", key: "photo-vl", capabilities: { vision: true } },
      { type: "llm", key: "text-model", capabilities: { vision: false } },
      { type: "embedding", key: "embedding", capabilities: { vision: true } },
    ] }));
  });
  const mock = createMockComfy({ bundledVideoEnhance: true });
  for (const server of [lmStudio, mock.server]) { server.listen(0, "127.0.0.1"); await once(server, "listening"); }
  const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}`, characterProfilesFile, setupProgressFile });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const origin = `http://127.0.0.1:${app.address().port}`;
  const connection = { host: "127.0.0.1", port: lmStudio.address().port };
  const generate = (extra) => fetch(origin + "/api/generate", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile({ panel: "character", ...extra })),
  });

  try {
    const bootstrap = await (await fetch(origin + "/api/bootstrap?panel=character")).json();
    assert.equal(bootstrap.connectionError, null);
    assert.deepEqual(bootstrap.defaults, CHARACTER_DEFAULTS);
    assert.ok(bootstrap.catalog.models.every((model) => /^KREA 2[\\/]/i.test(model)));
    assert.deepEqual(bootstrap.catalog.loras, CATALOG.loras);
    assert.deepEqual(bootstrap.catalog.loraChoices, ["KREA/nested/other.safetensors"]);
    assert.ok(!bootstrap.catalog.loraChoices.includes(character.lora));
    assert.equal(modelCalls, 0);
    const uploaded = await fetch(origin + "/api/upload?panel=character", {
      method: "POST", headers: { "Content-Type": "image/png" }, body: makePng(323, 485),
    });
    assert.equal(uploaded.status, 200);
    const { name: sourceName } = await uploaded.json();
    const calls = mock.calls.length;
    for (const extra of [{ characterProfileId: undefined }, { characterLora: character.lora, characterLoraStrength: character.weight }]) {
      const missing = await generate({ source: sourceName, ...extra });
      assert.equal(missing.status, 400);
      assert.match((await missing.json()).error, /Select a saved character/);
    }
    assert.equal(mock.calls.length, calls);
    assert.equal(mock.jobs.size, 0);

    const saved = await fetch(origin + "/api/character/profiles", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "create", profile: { ...character, traits: ["black hair"] } }),
    });
    assert.equal(saved.status, 200);
    const { profiles: [{ id: characterProfileId }] } = await saved.json();
    assert.equal((await generate({ characterProfileId, source: source.name })).status, 404);
    assert.equal((await generate({ characterProfileId, source: sourceName, sourceMode: "describe" })).status, 400);
    assert.equal((await generate({ characterProfileId, source: sourceName, references: [sourceName] })).status, 400);
    const beforeDirect = mock.calls.length;
    const direct = await generate({ characterProfileId, source: sourceName, sourceSize: { width: 640, height: 640 }, prompt: undefined,
      describeImage: undefined, useImageInKrea: undefined, width: 1216, height: 832, autoApprove: true });
    assert.equal(direct.status, 200);
    const result = await direct.json();
    assert.equal(result.autoApprove, true);
    const { graph } = mock.jobs.get(result.id);
    assert.equal(graph.source.inputs.image, sourceName);
    assert.equal(graph["6"].inputs.text, "black hair");
    assert.deepEqual(graph["55"].inputs.lora_1, { on: true, lora: character.lora, strength: character.weight, strengthTwo: null });
    assert.deepEqual(graph.resize.inputs, { image: ["source", 0], width: 320, height: 480, upscale_method: "area", crop: "disabled" });
    assert.deepEqual(graph.character_output_size.inputs, { image: ["3", 0], width: 323, height: 485, upscale_method: "lanczos", crop: "disabled" });
    assert.deepEqual(graph["47"].inputs.images, ["character_output_size", 0]);
    assert.equal(modelCalls, 0);
    assert.ok(mock.calls.slice(beforeDirect).every(({ path }) => path !== `/object_info/${VIDEO_ENHANCE_NODE}`));

    const catalogueResponse = await fetch(`${origin}/api/character/vision-models?${new URLSearchParams(connection)}`);
    assert.equal(catalogueResponse.status, 200);
    assert.deepEqual(await catalogueResponse.json(), { models: ["photo-vl"] });
    assert.equal(modelCalls, 1);
    const textSettings = { characterProfileId, describeImage: true, useImageInKrea: false, lm: connection };
    const beforeText = mock.calls.length;
    assert.equal((await generate({ ...textSettings, sourceSize: { width: 323, height: 485 } })).status, 400);
    for (const flags of [{ describeImage: "true" }, { useImageInKrea: null }, { describePose: "yes" }]) {
      assert.equal((await generate({ ...textSettings, ...flags, source: sourceName })).status, 400);
    }
    assert.equal(mock.calls.length, beforeText);
    assert.equal(modelCalls, 1);

    for (const visionModel of ["text-model", "PHOTO-VL"]) {
      const invalid = await generate({ ...textSettings, source: sourceName, visionModel });
      assert.equal(invalid.status, 400);
      assert.match((await invalid.json()).error, /Vision model/);
    }
    assert.equal(mock.jobs.size, 1);
    const textOnly = await generate({ ...textSettings, source: sourceName, prompt: "Evening portrait outside" });
    assert.equal(textOnly.status, 200);
    const textJob = await textOnly.json();
    assert.equal(textJob.lmSeed, undefined);
    const textGraph = mock.jobs.get(textJob.id).graph;
    assert.deepEqual(textGraph["2"].inputs.latent_image, ["19:10", 0]);
    assert.equal(textGraph["2"].inputs.denoise, 1);
    assert.deepEqual(textGraph["6"].inputs.text, ["character_prompt", 0]);
    assert.deepEqual(textGraph.character_prompt.inputs, { string_a: "Evening portrait outside", string_b: ["character_describe", 0], delimiter: "\n\n" });
    assert.equal(textGraph.character_describe.inputs.model, "photo-vl");
    assert.match(textGraph.character_describe.inputs.prompt, /Evening portrait outside/);
    assert.equal(textGraph.character_describe.inputs.port, connection.port);
    assert.equal(textGraph.character_describe.inputs.seed, undefined);
    assert.equal(textGraph.source.inputs.image, sourceName);
    assert.equal(textGraph.encode, undefined);
    const imageWithTraits = await generate({ ...textSettings, source: sourceName, useImageInKrea: true, denoise: 0.7 });
    assert.equal(imageWithTraits.status, 200);
    const imageGraph = mock.jobs.get((await imageWithTraits.json()).id).graph;
    assert.deepEqual(imageGraph["2"].inputs.latent_image, ["encode", 0]);
    assert.equal(imageGraph["2"].inputs.denoise, 0.7);
    assert.deepEqual(imageGraph["6"].inputs.text, ["character_prompt", 0]);
    assert.deepEqual(imageGraph.character_prompt.inputs, { string_a: "black hair", string_b: ["character_describe", 0], delimiter: ", " });
    assert.equal(mock.calls.slice(beforeText).some(({ path }) => path === "/upload/image"), false);
    await closeLmStudio();
    const disconnected = await fetch(`${origin}/api/character/vision-models?${new URLSearchParams(connection)}`);
    const unavailable = await disconnected.json();
    assert.deepEqual(unavailable.models, []);
    assert.match(unavailable.modelError, /LM Studio Local Server/);
  } finally {
    if (lmStudio.listening) await closeLmStudio();
    for (const server of [app, mock.server]) { server.close(); server.closeAllConnections(); }
    for (const socket of mock.sockets) socket.destroy();
    await rm(characterProfilesFile, { force: true });
    await rm(setupProgressFile, { force: true });
    await rm(join(directory, "workspace.json"), { force: true });
    await rmdir(directory);
  }

  function closeLmStudio() {
    const closed = once(lmStudio, "close");
    lmStudio.close(); lmStudio.closeAllConnections();
    return closed;
  }
});
