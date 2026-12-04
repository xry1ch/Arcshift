import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { buildPrompt, DEFAULTS, FINISH_FIELDS } from "../workflow.mjs";
import { CATALOG } from "./mock-comfy.mjs";

test("Krea 2 ships with empty prompts in ComfyUI and Framefield", () => {
  const workflow = JSON.parse(readFileSync(new URL("../workflows/KREA 2.json", import.meta.url), "utf8"));
  for (const id of [6, 17, 35, 61]) {
    const node = workflow.nodes.find((item) => item.id === id);
    assert.equal(node.widgets_values[0], "", `Node ${id} widget value`);
    assert.equal(node.widgets_values_named.text, "", `Node ${id} named widget value`);
  }
  assert.equal(DEFAULTS.prompt, "");
  assert.equal(DEFAULTS.negative, "");
});

test("el workflow conserva el muestreo y la aprobación obligatoria con el prompt negativo vacío", () => {
  const values = structuredClone(DEFAULTS);
  values.prompt = "A quiet sunlit room";
  values.randomSeed = false;
  const { prompt, seed } = buildPrompt(values, CATALOG);
  assert.equal(seed, 688209564792674);
  assert.equal(prompt["2"].inputs.steps, 10);
  assert.equal(prompt["2"].inputs.cfg, 1);
  assert.equal(prompt["2"].inputs.sampler_name, "euler");
  assert.equal(prompt["2"].inputs.scheduler, "beta");
  assert.equal(prompt["19:10"].inputs.width, 1280);
  assert.equal(prompt["19:10"].inputs.height, 720);
  assert.equal(prompt["17"].inputs.text, "");
  assert.equal(prompt["6"].inputs.text, values.prompt);
  assert.equal(prompt["36"], undefined);
  assert.equal(prompt["48"], undefined);
  assert.deepEqual(prompt["47"].inputs.images, ["3", 0]);
  assert.deepEqual(prompt["69"].inputs, { images: ["47", 0], filename_prefix: "ComfyUI" });
  assert.equal(Object.values(prompt).filter((node) => node.class_type.includes("SaveImage")).length, 1);
  for (const node of Object.values(prompt)) for (const value of Object.values(node.inputs)) {
    if (Array.isArray(value)) assert.ok(prompt[value[0]], `Referencia válida: ${value[0]}`);
  }
});

test("se conserva el orden, los interruptores y las fuerzas independientes de LoRA", () => {
  const loras = [
    { name: CATALOG.loras[1], enabled: true, strength: 0.16, strengthClip: 0.4 },
    { name: CATALOG.loras[0], enabled: false, strength: 1, strengthClip: null },
  ];
  const values = { ...structuredClone(DEFAULTS), prompt: "A landscape", loras };
  const { prompt } = buildPrompt(values, CATALOG);
  assert.deepEqual(prompt["55"].inputs.lora_1, { lora: loras[0].name, on: true, strength: 0.16, strengthTwo: 0.4 });
  assert.deepEqual(prompt["55"].inputs.lora_2, { lora: loras[1].name, on: false, strength: 1, strengthTwo: null });
});

test("LM Studio conserva las instrucciones completas y aplica el acabado antes de aprobar", () => {
  for (const systemPrompt of ["Make the composition clear.", "Return a structured prompt.\nPreserve accents: caf?."]) {
    const values = { ...structuredClone(DEFAULTS), prompt: "A landscape", lmEnabled: true, finishEnabled: true };
    values.lm.systemPrompt = systemPrompt;
    const { prompt } = buildPrompt(values, CATALOG);
    assert.equal(prompt["36"].class_type, "> LMStudio");
    assert.equal(prompt["36"].inputs.system_message, systemPrompt);
    assert.equal(prompt["36"].inputs.max_tokens, 60000);
    assert.equal(prompt["36"].inputs.unload_llm, true);
    assert.deepEqual(prompt["6"].inputs.text, ["36", 0]);
    for (const field of FINISH_FIELDS) assert.equal(prompt["48"].inputs[field.key], DEFAULTS.finish[field.key]);
    assert.deepEqual(prompt["48"].inputs.image, ["3", 0]);
    assert.deepEqual(prompt["47"].inputs.images, ["48", 0]);
    assert.deepEqual(prompt["69"].inputs.images, ["47", 0]);
  }
});

test("errores de entrada, nodos ausentes y archivos ajenos se rechazan antes de enviar", () => {
  const values = { ...structuredClone(DEFAULTS), prompt: "A landscape" };
  for (const invalid of [
    { prompt: " " }, { sampler: "unknown" }, { width: 721 }, { steps: 0 },
    { model: "../private.safetensors" }, { loras: [{ name: "missing", enabled: true, strength: 1 }] },
    { lmEnabled: true, lm: { ...values.lm, host: "example.com" } },
    { finishEnabled: true, finish: { ...values.finish, exposure: NaN } },
  ]) assert.throws(() => buildPrompt({ ...values, ...invalid }, CATALOG));
  assert.throws(() => buildPrompt(values, { ...CATALOG, nodes: CATALOG.nodes.filter((name) => name !== "ArcshiftImageApproval") }), /Missing ComfyUI nodes/);
  const result = buildPrompt({ ...values, loras: [{ name: "missing", enabled: false, strength: 0 }] }, CATALOG);
  assert.equal(result.prompt["55"].inputs.lora_1.on, false);
});

test("la seed aleatoria cambia entre ejecuciones y no modifica los ajustes", () => {
  const values = { ...structuredClone(DEFAULTS), prompt: "A landscape", randomSeed: true };
  const original = structuredClone(values);
  const a = buildPrompt(values, CATALOG);
  const b = buildPrompt(values, CATALOG);
  assert.ok(Number.isSafeInteger(a.seed));
  assert.notEqual(a.seed, b.seed);
  assert.deepEqual(values, original);
});
