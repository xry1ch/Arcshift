import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CHARACTER_DEFAULTS } from "../character-workspace.mjs";
import { createApp } from "../server.mjs";
import { CATALOG, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const jpeg = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AI0AoHf/2Q==";
const cover = `data:image/jpeg;base64,${jpeg}`;
const sourceJpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCABAAUADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCMAVUQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB//2Q==", "base64");
const dataUri = (bytes) => `data:image/jpeg;base64,${bytes.toString("base64")}`;

function paddedJpeg(bytes, size) {
  // JPEG decoders ignore arbitrary data in application segments.
  const segments = [bytes.subarray(0, 2)];
  for (let remaining = size - bytes.length; remaining > 0;) {
    const segment = Buffer.alloc(Math.min(remaining, 60 * 1024));
    segment.writeUInt16BE(0xffef, 0); segment.writeUInt16BE(segment.length - 2, 2);
    segments.push(segment);
    remaining -= segment.length;
  }
  return dataUri(Buffer.concat([...segments, bytes.subarray(2)]));
}

test("Character profiles persist concurrent changes and apply the latest saved LoRA and weight", async () => {
  const directory = await mkdtemp(join(tmpdir(), "workflow-studio-characters-"));
  const characterProfilesFile = join(directory, "characters.json");
  const mock = createMockComfy();
  async function listen(app) {
    app.listen(0, "127.0.0.1");
    await once(app, "listening");
    return app;
  }
  async function close(app) {
    const closed = once(app, "close");
    app.close(); app.closeAllConnections();
    await closed;
  }
  await listen(mock.server);
  const comfyUrl = `http://127.0.0.1:${mock.server.address().port}`;
  const start = () => listen(createApp({ comfyUrl, characterProfilesFile }));
  let app = await start();
  const url = (path) => `http://127.0.0.1:${app.address().port}${path}`;
  const request = (path, data) => fetch(url(path), data && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const route = "/api/character/profiles";
  const update = (data) => request(route, data);
  async function profiles() {
    const result = await request(route);
    assert.equal(result.status, 200);
    return (await result.json()).profiles;
  }
  const loras = CATALOG.loras.filter((name) => /^KREA[\\/]/i.test(name));
  const model = { name: "  Portrait  ", lora: loras[0], weight: 0.6, cover };
  const create = (fields) => update({ action: "create", profile: { ...model, ...fields } });

  try {
    assert.deepEqual(await profiles(), []);
    const [first, second] = await Promise.all([create({}), create({ name: "Field notes", cover: null })]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal((await create({ name: "PORTRAIT" })).status, 409);
    const invalidDimensions = Buffer.from(jpeg, "base64");
    invalidDimensions.writeUInt16BE(257, invalidDimensions.indexOf(Buffer.from([0xff, 0xc0])) + 7);
    const invalidCoverSource = Buffer.from(sourceJpeg);
    invalidCoverSource.writeUInt16BE(641, invalidCoverSource.indexOf(Buffer.from([0xff, 0xc0])) + 7);
    const framing = { x: 0.6, y: 0.4, zoom: 2 };
    for (const fields of [
      { name: "" }, { name: "x".repeat(81) }, { weight: 0.39 }, { weight: 1.01 }, { lora: "H3/model.safetensors" },
      { lora: "KREA/../model.safetensors" }, { cover: "data:image/svg+xml;base64,YQ==" },
      { cover: dataUri(invalidDimensions) }, { cover: dataUri(Buffer.alloc(49 * 1024)) },
      { coverSource: dataUri(sourceJpeg) }, { coverCrop: framing },
      { cover: null, coverSource: dataUri(sourceJpeg), coverCrop: framing },
      { coverSource: dataUri(invalidCoverSource), coverCrop: framing },
      { coverSource: dataUri(Buffer.alloc(97 * 1024)), coverCrop: framing },
      { coverSource: dataUri(sourceJpeg), coverCrop: { ...framing, x: -0.01 } },
      { coverSource: dataUri(sourceJpeg), coverCrop: { ...framing, y: 1.01 } },
      { coverSource: dataUri(sourceJpeg), coverCrop: { ...framing, zoom: 3.01 } },
      { traits: "Brown hair" }, { traits: ["Hair", 1] }, { traits: ["x".repeat(121)] },
      { traits: Array.from({ length: 25 }, (_, index) => `Trait ${index}`) },
      { triggerWord: 123 }, { triggerWord: "x".repeat(121) },
    ]) assert.equal((await create({ name: "Unused", ...fields })).status, 400);

    const saved = await profiles();
    assert.equal(saved.length, 2);
    const portrait = saved.find(({ name }) => name === "Portrait");
    assert.match(portrait.id, /^[a-f0-9-]{36}$/);
    assert.equal(portrait.cover, cover);
    assert.equal(portrait.coverSource, undefined);
    assert.equal(portrait.traits, undefined);
    assert.equal(portrait.triggerWord, undefined);
    const legacy = JSON.stringify({ profiles: saved.map((profile) => ({ ...profile, weight: profile.id === portrait.id ? -0.75 : 1.5 })) });
    await writeFile(characterProfilesFile, legacy);
    assert.deepEqual(Object.fromEntries((await profiles()).map(({ name, weight }) => [name, weight])), { Portrait: 0.4, "Field notes": 1 });
    assert.equal(await readFile(characterProfilesFile, "utf8"), legacy);

    const traits = ["Brown hair", "Green eyes"];
    const triggerWord = "ff_portrait";
    const edited = { name: "Portrait evening", lora: loras[1], weight: 0.75, cover, coverSource: dataUri(sourceJpeg), coverCrop: framing };
    assert.equal((await update({ action: "edit", id: portrait.id, profile: { ...edited, weight: 1.2 } })).status, 400);
    const reply = await update({ action: "edit", id: portrait.id, profile: { ...edited,
      traits: ["  Brown hair  ", " ", "brown HAIR", "Green eyes"], triggerWord: `  ${triggerWord}  `,
    } });
    assert.equal(reply.status, 200);
    assert.deepEqual((await reply.json()).profiles.find(({ id }) => id === portrait.id), { id: portrait.id, ...edited, traits, triggerWord });

    await close(app);
    app = await start();
    assert.deepEqual((await profiles()).find(({ id }) => id === portrait.id), { id: portrait.id, ...edited, traits, triggerWord });
    const uploaded = await fetch(url("/api/upload?panel=character"), {
      method: "POST", headers: { "Content-Type": "image/png" }, body: makePng(320, 480),
    });
    assert.equal(uploaded.status, 200);
    const { name: source } = await uploaded.json();
    const generate = () => request("/api/generate", {
      ...CHARACTER_DEFAULTS, panel: "character", source, characterProfileId: portrait.id, characterLora: loras[0], characterLoraStrength: 1.8,
    });
    const generated = await generate();
    assert.equal(generated.status, 200);
    const { graph } = mock.jobs.get((await generated.json()).id);
    assert.deepEqual(graph["55"].inputs.lora_1, { on: true, lora: edited.lora, strength: edited.weight, strengthTwo: null });
    assert.equal(graph["6"].inputs.text, [triggerWord, ...traits].join(", "));

    const cleared = await update({ action: "edit", id: portrait.id, profile: { ...edited, cover: null, coverSource: null, coverCrop: null } });
    assert.equal(cleared.status, 200);
    assert.deepEqual((await cleared.json()).profiles.find(({ id }) => id === portrait.id), {
      id: portrait.id, name: edited.name, lora: edited.lora, weight: edited.weight, cover: null, traits, triggerWord,
    });
    const longTraits = Array.from({ length: 24 }, (_, index) => `${String(index).padStart(2, "0")}${"\u00e9".repeat(118)}`);
    const limitProfile = {
      ...edited, traits: longTraits, cover: paddedJpeg(Buffer.from(jpeg, "base64"), 48 * 1024), coverSource: paddedJpeg(sourceJpeg, 96 * 1024),
    };
    const escapedEdit = JSON.stringify({ action: "edit", id: portrait.id, profile: limitProfile }).replaceAll("\u00e9", "\\u00e9");
    assert.ok(Buffer.byteLength(escapedEdit) > 208 * 1024);
    const editedAtLimits = await fetch(url(route), { method: "POST", headers: { "Content-Type": "application/json" }, body: escapedEdit });
    assert.equal(editedAtLimits.status, 200);
    assert.equal((await editedAtLimits.json()).profiles.find(({ id }) => id === portrait.id).traits.length, 24);

    const clearedTraits = await update({ action: "edit", id: portrait.id, profile: { ...edited, traits: [], triggerWord: "" } });
    assert.equal(clearedTraits.status, 200);
    const clearedDetails = (await clearedTraits.json()).profiles.find(({ id }) => id === portrait.id);
    assert.equal(clearedDetails.traits, undefined);
    assert.equal(clearedDetails.triggerWord, undefined);
    assert.equal((await update({ action: "delete", id: portrait.id })).status, 200);
    assert.deepEqual((await profiles()).map(({ name }) => name), ["Field notes"]);
    assert.equal((await generate()).status, 404);
    await writeFile(characterProfilesFile, "{incomplete");
    assert.equal((await request(route)).status, 500);
    assert.equal((await create({})).status, 500);
    assert.equal(await readFile(characterProfilesFile, "utf8"), "{incomplete");
  } finally {
    for (const socket of mock.sockets) socket.destroy();
    await Promise.all([close(app), close(mock.server)]);
    await rm(characterProfilesFile, { force: true });
    await rmdir(directory);
  }
});
