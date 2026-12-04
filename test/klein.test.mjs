import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { buildEditPrompt, buildMaskPrompt, EDIT_DEFAULTS } from "../klein.mjs";
import { pngAsset, readLimited } from "../images.mjs";
import { makePng } from "./png.mjs";
import { CATALOG } from "./mock-comfy.mjs";

const source = pngAsset(makePng(640, 960)), reference = pngAsset(makePng(512, 512)), mask = pngAsset(makePng(640, 960, () => [255, 255, 255]));
const settings = () => ({ ...structuredClone(EDIT_DEFAULTS), prompt: "Use the jacket from image 2 on image 1", randomSeed: false });
const catalog = { ...CATALOG, models: [EDIT_DEFAULTS.model], loras: EDIT_DEFAULTS.loras.map((item) => item.name) };
test("Klein ships without saved prompts or selected source images", () => {
  const { nodes, definitions } = JSON.parse(readFileSync(new URL("../workflows/KLEIN EDIT.json", import.meta.url), "utf8"));
  const templateNodes = [...nodes, ...definitions.subgraphs.flatMap(({ nodes }) => nodes)];
  for (const [id, index] of [[92, 2], [75, 2], [138, 0], [74, 0], [153, 0]]) {
    const node = templateNodes.find((item) => item.id === id);
    assert.equal(node.widgets_values[index], "");
    assert.equal(node.widgets_values_named.text, "");
  }
  for (const node of nodes.filter(({ type }) => type === "LoadImage")) {
    assert.equal(node.widgets_values[0], "");
    assert.equal(node.widgets_values_named.image, "");
    assert.equal(node.properties.image ?? "", "");
  }
  assert.equal(EDIT_DEFAULTS.prompt, "");
});

test("Klein edits the source without unused branches or reference nodes", () => {
  const { prompt } = buildEditPrompt(settings(), catalog, { source });
  assert.equal(prompt["19:13"].inputs.type, "flux2");
  assert.equal(prompt["19:10"].class_type, "EmptyFlux2LatentImage");
  assert.equal(prompt["19:10"].inputs.height, 960);
  assert.equal(prompt.sigmas.inputs.steps, 10);
  assert.equal(prompt.reference_2_encode, undefined);
  assert.equal(prompt.crop, undefined);
  assert.equal(prompt["47"].class_type, "ArcshiftImageApproval");
  assert.deepEqual(prompt["69"].inputs.images, ["47", 0]);
  assert.ok(!Object.values(prompt).some((node) => ["ImageScaleBy", "ImageScaleToTotalPixels", "SAMLoader"].includes(node.class_type)));
});
test("optional reference is encoded independently and appended to both conditioning branches", () => {
  const { prompt } = buildEditPrompt(settings(), catalog, { source, reference });
  assert.equal(prompt.source.inputs.image, source.name);
  assert.equal(prompt.reference.inputs.image, reference.name);
  assert.deepEqual(prompt.reference_2_positive.inputs.conditioning, ["base_positive", 0]);
  assert.deepEqual(prompt.reference_2_negative.inputs.conditioning, ["base_negative", 0]);
  assert.deepEqual(prompt.guider.inputs.positive, ["reference_2_positive", 0]);
  assert.equal(prompt["19:10"].inputs.width, source.width);
});
test("masked editing samples the selected crop and composites after photo finish", () => {
  const values = { ...settings(), maskEnabled: true, finishEnabled: true, region: { x: 128, y: 256, width: 256, height: 384 } };
  const { prompt } = buildEditPrompt(values, catalog, { source, reference, mask });
  assert.deepEqual(prompt.crop.inputs, { image: ["source", 0], ...values.region });
  assert.equal(prompt["19:10"].class_type, "SetLatentNoiseMask");
  assert.deepEqual(prompt["19:10"].inputs.mask, ["crop_mask", 0]);
  assert.equal(prompt.sigmas.inputs.width, 256);
  assert.deepEqual(prompt.composite.inputs, { destination: ["source", 0], source: ["48", 0], mask: ["crop_mask", 0], x: 128, y: 256, resize_source: false });
  assert.deepEqual(prompt["47"].inputs.images, ["composite", 0]);
  for (const node of Object.values(prompt)) for (const input of Object.values(node.inputs)) if (Array.isArray(input)) assert.ok(prompt[input[0]], input[0]);
});
test("editing rejects missing, mismatched and outside image or mask references", () => {
  assert.throws(() => buildEditPrompt(settings(), catalog, {}), /source image/);
  assert.throws(() => buildEditPrompt(settings(), catalog, { source: { ...source, name: "../other.png" } }), /source image/);
  for (const region of [{ x: 1, y: 0, width: 16, height: 16 }, { x: 624, y: 0, width: 32, height: 32 }]) assert.throws(() => buildEditPrompt({ ...settings(), maskEnabled: true, region }, catalog, { source, mask }), /inside/);
  assert.throws(() => buildEditPrompt({ ...settings(), maskEnabled: true, region: { x: 0, y: 0, width: 32, height: 32 } }, catalog, { source, mask: reference }), /match/);
  assert.throws(() => buildEditPrompt(settings(), { ...catalog, nodes: [] }, { source }), /Missing ComfyUI nodes/);
});
test("SAM selection is a separate image-only preview without approval or final saving", () => {
  const { prompt } = buildMaskPrompt({ target: "jacket", model: EDIT_DEFAULTS.maskModel }, catalog, source);
  assert.equal(prompt.detect.class_type, "SAM3_Detect");
  assert.equal(prompt.text.inputs.text, "jacket");
  assert.equal(prompt.mask_preview.class_type, "ArcshiftPreviewImage");
  assert.ok(!Object.values(prompt).some((node) => /SaveImage|Approval|VideoTrack/.test(node.class_type)));
  assert.throws(() => buildMaskPrompt({ target: "", model: EDIT_DEFAULTS.maskModel }, catalog, source), /Describe/);
});
test("image validation rejects malformed or oversized image bodies before upload", async () => {
  assert.throws(() => pngAsset(Buffer.from("not a PNG")), /PNG/);
  assert.throws(() => pngAsset(makePng(17, 32)), /dimensions/);
  async function* bytes() { yield Buffer.alloc(3); yield Buffer.alloc(3); }
  await assert.rejects(readLimited(bytes(), 5), /too large/);
});
