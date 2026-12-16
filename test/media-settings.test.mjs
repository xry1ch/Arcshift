import assert from "node:assert/strict";
import { test } from "node:test";
import { readMediaSettings } from "../public/media-settings.js";
import { makePng } from "./png.mjs";

function box(type, data) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + data.length);
  header.write(type, 4);
  return Buffer.concat([header, data]);
}

test("Preview reads PNG generation parameters while preserving multiline prompts", async () => {
  const image = makePng(16, 16);
  const data = Buffer.from("parameters\0- Subject: A boat\n- Camera: Wide\nSteps: 8, Sampler: Euler a, Seed: 0, Size: 768x1344");
  const tag = box("tEXt", data);
  tag.writeUInt32BE(data.length);
  const file = new Blob([image.subarray(0, -12), tag, Buffer.alloc(4), image.subarray(-12)]);
  const result = await readMediaSettings(file, "video");
  assert.equal(result.workspaceId, "generation");
  assert.deepEqual(result.settings, { prompt: "- Subject: A boat\n- Camera: Wide", steps: 8, sampler: "euler_ancestral",
    seed: 0, randomSeed: false, width: 768, height: 1344 });
  await assert.rejects(readMediaSettings(new Blob([image]), "generation"), /No compatible settings/);
});

test("Preview skips MP4 media data and imports H3 settings without following file references", async () => {
  const prompt = {
    h3_conditioning: { class_type: "MiniMaxH3ImageToVideo", inputs: { width: 640, height: 960, first_frame: ["source", 0], length: 73, prompt: "Follow the boat" } },
    h3_noise: { inputs: { noise_seed: 73 } },
    source: { inputs: { image: "source.png" } },
    h3_loras: { inputs: { stack_data: JSON.stringify([{ on: true, str: 0.6, lora: "water" }]) } },
  };
  const comment = box("data", Buffer.from(JSON.stringify({ prompt })));
  const file = new Blob([box("ftyp", Buffer.from("isom")), box("mdat", Buffer.alloc(16)),
    box("moov", box("udta", box("meta", Buffer.concat([Buffer.alloc(4), box("ilst", box("cmt ", comment))]))))]);
  const { workspaceId, settings } = await readMediaSettings(file, "generation");
  assert.equal(workspaceId, "video");
  assert.equal(settings.mode, "i2va");
  assert.equal(settings.duration, 3);
  assert.equal(settings.seed, 73);
  assert.equal(settings.source, undefined);
  assert.deepEqual(settings.loras, [{ name: "water", enabled: true, strength: 0.6 }]);
});
