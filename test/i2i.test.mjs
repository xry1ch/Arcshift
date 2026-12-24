import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { lstat, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildI2iPrompt, I2I_DEFAULTS } from "../i2i.mjs";
import { createImageLibrary, libraryImageName } from "../image-library.mjs";
import { createApp } from "../server.mjs";
import { CATALOG, createImageLibraryFixture, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const asset = { name: `workflow-studio-${"a".repeat(64)}.png`, width: 640, height: 480 };
const settings = (extra = {}) => ({ ...structuredClone(I2I_DEFAULTS), character: { ...I2I_DEFAULTS.character, model: CATALOG.visionModels[0] }, gridEnabled: true, prompt: "A sunlit garden", source: "pasted/portrait.png", ...extra });

test("I2I encodes and center-crops the source, keeps KREA settings and always approves before saving", () => {
  for (const gridEnabled of [true, false]) for (const characterEnabled of [true, false]) {
    const values = settings({ gridEnabled, characterEnabled, randomSeed: false });
    const { prompt: graph, seed } = buildI2iPrompt(values, CATALOG, asset);
    assert.equal(seed, I2I_DEFAULTS.seed);
    assert.equal(graph.source.class_type, "LoadImage");
    assert.equal(graph.source.inputs.image, gridEnabled ? values.source : asset.name);
    assert.deepEqual(graph.resize.inputs, { image: ["source", 0], upscale_method: "area", width: 1320, height: 1920, crop: "center" });
    assert.deepEqual(graph.encode.inputs, { pixels: ["resize", 0], vae: ["19:4", 0] });
    assert.deepEqual(graph["2"].inputs.latent_image, ["encode", 0]);
    assert.equal(graph["2"].inputs.denoise, 0.73);
    assert.equal(graph["2"].inputs.scheduler, "normal");
    assert.deepEqual(graph["6"].inputs.text, characterEnabled ? ["51", 0] : values.prompt);
    assert.equal(graph["17"].inputs.text, "");
    if (characterEnabled) {
      assert.deepEqual(graph["51"].inputs.image, ["source", 0]);
      assert.equal(graph["51"].inputs.additional_instructions, values.prompt);
      assert.equal(graph["51"].inputs.reuse_last_prompt, false);
      assert.equal(graph["51"].inputs.character_info, "");
    }
    assert.deepEqual(graph["47"].inputs.images, ["3", 0]);
    assert.deepEqual(graph["69"].inputs.images, ["47", 0]);
    assert.equal(graph["19:10"], undefined);
    assert.equal(graph["36"], undefined);
    assert.ok(Object.values(graph).every((node) => !/FaceDetailer|SAMLoader|Detector/.test(node.class_type)));
    for (const node of Object.values(graph)) for (const input of Object.values(node.inputs)) if (Array.isArray(input)) assert.ok(graph[input[0]]);
  }
  const workflow = readFileSync(new URL("../workflows/KREA 2 I2I.json", import.meta.url), "utf8");
  assert.doesNotMatch(workflow, /Face Detailer|FaceDetailer|UltralyticsDetectorProvider|SAMLoader|LMStudioPastedImageGrid/);
  const { nodes } = JSON.parse(workflow);
  for (const id of [6, 17]) {
    const node = nodes.find((item) => item.id === id);
    assert.equal(node.widgets_values[0], "");
    assert.equal(node.widgets_values_named.text, "");
  }
  assert.equal(nodes.find((node) => node.id === 56).type, "LoadImage");
});

test("Character Prompt supports a blank manual prompt, replacements, extra direction and optional finish", () => {
  const values = settings({ prompt: "", characterEnabled: true, finishEnabled: true });
  values.character.ignore_background = true;
  values.character.background_override = "A garden";
  values.character.additional_instructions = "Soft lighting";
  const { prompt } = buildI2iPrompt(values, CATALOG);
  assert.equal(prompt["51"].inputs.additional_instructions, "Soft lighting");
  assert.equal(prompt["51"].inputs.background_override, "A garden");
  assert.equal(prompt["51"].inputs.ignore_background, true);
  assert.deepEqual(prompt["48"].inputs.image, ["3", 0]);
  assert.deepEqual(prompt["47"].inputs.images, ["48", 0]);
  assert.throws(() => buildI2iPrompt({ ...values, characterEnabled: false }, CATALOG), /Enter a prompt/);
});

test("I2I validates image paths, LM connection, dimensions and required nodes before submission", () => {
  for (const name of ["image.png", "../image.png", "pasted/../image.png", "pasted//image.png", "pasted/C:/image.png", "pasted\\image.png", "pasted/image\0.png"]) assert.throws(() => libraryImageName(name));
  for (const extra of [{ gridEnabled: "true" }, { width: 16384, height: 16384 }, { denoise: 1.1 }, { gridEnabled: false }]) assert.throws(() => buildI2iPrompt(settings(extra), CATALOG));
  assert.equal(I2I_DEFAULTS.character.model, "");
  assert.throws(() => buildI2iPrompt(settings({ characterEnabled: true, character: I2I_DEFAULTS.character }), CATALOG), /Select a vision model/);
  const values = settings({ characterEnabled: true });
  for (const server_url of ["http://example.com:1234", "file:///C:/image", "http://user:pass@127.0.0.1:1234", "http://127.0.0.1:1234/path"]) assert.throws(() => buildI2iPrompt({ ...values, character: { ...values.character, server_url } }, CATALOG), /local LM Studio/);
  assert.throws(() => buildI2iPrompt(values, { ...CATALOG, nodes: CATALOG.nodes.filter((node) => node !== "ArcshiftCharacterPrompt") }), /Missing ComfyUI nodes/);
  assert.doesNotThrow(() => buildI2iPrompt(settings({ gridEnabled: false }), { ...CATALOG, nodes: CATALOG.nodes.filter((node) => node !== "ArcshiftCharacterPrompt") }, asset));
});

test("I2I uses the configured gallery and can still queue a source from the original library", async (t) => {
  const fixture = await createImageLibraryFixture();
  t.after(fixture.cleanup);
  const gallery = "Media/Portraits";
  const folder = join(fixture.directory, gallery, "2026");
  await mkdir(folder, { recursive: true });
  const bytes = makePng(32, 32);
  await writeFile(join(folder, "portrait.png"), bytes);
  const progressFile = join(fixture.directory, "onboarding.json");
  await writeFile(progressFile, JSON.stringify({ stage: "complete", storage: { tabs: {}, galleryFolder: gallery } }));

  const mock = createMockComfy();
  mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
  const app = createApp({ ...fixture.options, comfyUrl: `http://127.0.0.1:${mock.server.address().port}`, setupProgressFile: progressFile });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const origin = `http://127.0.0.1:${app.address().port}`;
  try {
    const original = "pasted/portrait.png";
    const requested = await fetch(origin + `/api/pasted-images?${new URLSearchParams({ selected: original })}`);
    const catalog = await requested.json();
    assert.equal(requested.status, 200);
    assert.equal(catalog.selection, original);
    assert.equal(catalog.root, gallery);
    assert.deepEqual(catalog.folders, ["", "2026"]);
    assert.deepEqual(catalog.images, [`${gallery}/2026/portrait.png`]);

    const imported = await fetch(origin + "/api/pasted-images?folder=2026", { method: "POST", headers: { "Content-Type": "image/png" }, body: bytes });
    const { filename } = await imported.json();
    assert.equal(imported.status, 200);
    assert.match(filename, /^Media\/Portraits\/2026\/clipboard_/);
    assert.deepEqual(await readFile(join(fixture.directory, filename)), bytes);
    assert.notDeepEqual(await readFile(join(fixture.directory, original)), bytes);
    for (const source of [filename, original, "Media/Other/portrait.png"]) {
      const generated = await fetch(origin + "/api/generate", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings({ panel: "i2i", source })),
      });
      if (source.startsWith("Media/Other/")) {
        assert.equal(generated.status, 400);
        continue;
      }
      const { id } = await generated.json();
      assert.equal(generated.status, 200);
      assert.equal(mock.jobs.get(id).graph.source.inputs.image, source);
    }
  } finally {
    app.close(); app.closeAllConnections(); for (const socket of mock.sockets) socket.destroy(); mock.server.close(); mock.server.closeAllConnections();
  }
});

test("Image Library requires existing folders when opening or adding an image", async (t) => {
  const fixture = await createImageLibraryFixture();
  t.after(fixture.cleanup);
  const missingRoot = join(fixture.directory, "missing-library");
  const bytes = makePng(32, 32);
  for (const [directory, folder] of [[missingRoot, ""], [fixture.options.imageLibraryDirectory, "Missing folder"]]) {
    const library = createImageLibrary({ directory, openFolder: () => assert.fail("Missing folder opened") });
    await assert.rejects(library.open(folder), { status: 404 });
    await assert.rejects(library.save(folder, bytes), { status: 404 });
    await assert.rejects(lstat(join(directory, folder)), { code: "ENOENT" });
  }
});

test("I2I uses a native image library and shares approval, cancel and save", async (t) => {
  const fixture = await createImageLibraryFixture();
  t.after(fixture.cleanup);
  const { imageLibraryDirectory } = fixture.options;
  const openedFolders = [];
  const mock = createMockComfy(); mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
  const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}`, ...fixture.options, openLibraryFolder: async (folder) => { openedFolders.push(folder); } });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const origin = `http://127.0.0.1:${app.address().port}`;
  const call = async (path, data) => {
    const response = await fetch(origin + path, { method: data ? "POST" : "GET", headers: data ? { "Content-Type": "application/json" } : {}, body: data ? JSON.stringify(data) : undefined });
    return { status: response.status, data: await response.json() };
  };
  try {
    const bootstrap = await call("/api/bootstrap?panel=i2i");
    assert.equal(bootstrap.data.connectionError, null);
    assert.deepEqual(bootstrap.data.catalog.visionModels, CATALOG.visionModels);
    assert.equal(bootstrap.data.defaults.characterEnabled, false);
    assert.equal(bootstrap.data.defaults.gridEnabled, false);
    const catalogue = (await call("/api/pasted-images?refresh=1")).data;
    assert.deepEqual(new Set(catalogue.images), new Set(["pasted/portrait.png", "pasted/Scenes/landscape.png"]));
    assert.deepEqual(new Set(catalogue.folders), new Set(["", "Scenes"]));
    const thumbnailUrl = origin + "/api/pasted-thumbnail?filename=pasted%2Fportrait.png";
    const image = await fetch(thumbnailUrl);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/webp");
    assert.equal(Buffer.from(await image.arrayBuffer()).toString("ascii", 8, 12), "WEBP");
    const etag = image.headers.get("etag");
    assert.ok(etag);
    const conditionalThumbnail = () => fetch(thumbnailUrl, { headers: { "If-None-Match": etag } });
    assert.equal((await conditionalThumbnail()).status, 304);
    const bytes = makePng(640, 480);
    await writeFile(join(imageLibraryDirectory, "portrait.png"), bytes);
    const original = await fetch(origin + "/api/pasted-image?filename=pasted%2Fportrait.png");
    assert.equal(original.status, 200);
    assert.equal(original.headers.get("content-disposition"), "attachment");
    assert.deepEqual(Buffer.from(await original.arrayBuffer()), bytes);
    assert.equal((await call("/api/pasted-image?filename=Other%2Fportrait.png")).status, 400);
    const updated = (await call("/api/pasted-images?refresh=1")).data;
    assert.notEqual(updated.versions["pasted/portrait.png"], catalogue.versions["pasted/portrait.png"]);
    assert.equal((await conditionalThumbnail()).status, 200);
    assert.equal((await call("/api/pasted-images/open-folder", { folder: "Scenes" })).status, 200);
    assert.equal((await call("/api/pasted-images/open-folder", { folder: "" })).status, 200);
    assert.deepEqual(openedFolders, [join(imageLibraryDirectory, "Scenes"), imageLibraryDirectory]);
    const uploaded = await fetch(origin + "/api/upload", { method: "POST", headers: { "Content-Type": "image/png" }, body: bytes }).then((response) => response.json());
    assert.equal((await call("/api/pasted-images")).data.images.length, 2);
    const direct = await call("/api/generate", settings({ panel: "i2i", gridEnabled: false, source: uploaded.name }));
    assert.equal(direct.status, 200);
    assert.equal(mock.jobs.get(direct.data.id).graph.source.inputs.image, uploaded.name);
    assert.equal((await call("/api/generate", settings({ panel: "i2i", source: "pasted/missing.png" }))).status, 404);
    const saved = await fetch(origin + "/api/pasted-images?folder=Scenes", { method: "POST", headers: { "Content-Type": "image/png" }, body: bytes }).then((response) => response.json());
    assert.match(saved.filename, /^pasted\/Scenes\//);
    assert.deepEqual(await readFile(join(fixture.directory, saved.filename)), bytes);
    assert.ok((await call("/api/pasted-images")).data.images.includes(saved.filename));
    const grid = await call("/api/generate", settings({ panel: "i2i", characterEnabled: true, prompt: "", source: saved.filename }));
    assert.equal(grid.status, 200);
    assert.deepEqual(mock.jobs.get(grid.data.id).graph.source, { class_type: "LoadImage", inputs: { image: saved.filename } });
    await call("/api/cancel", { id: direct.data.id });
    mock.jobs.get(grid.data.id).status = "approval";
    const review = (await call(`/api/jobs/${grid.data.id}`)).data.approval;
    assert.equal((await call("/api/decision", { id: grid.data.id, requestId: review.request_id, decision: "accept" })).status, 200);
    assert.equal((await call(`/api/jobs/${grid.data.id}`)).data.status, "saved");
    const count = mock.calls.length;
    assert.equal((await fetch(origin + "/api/pasted-thumbnail?filename=..%2Fimage.png")).status, 400);
    assert.equal((await fetch(origin + "/api/pasted-images?folder=..", { method: "POST", headers: { "Content-Type": "image/png" }, body: bytes })).status, 400);
    assert.equal((await fetch(origin + "/api/pasted-images", { method: "POST", headers: { "Content-Type": "image/png", Origin: "https://example.com" }, body: bytes })).status, 403);
    assert.equal((await call("/api/pasted-images/open-folder", { folder: ".." })).status, 400);
    const outside = join(fixture.directory, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "unlisted.png"), bytes);
    await symlink(outside, join(imageLibraryDirectory, "Linked"), "junction");
    assert.ok(!(await call("/api/pasted-images?refresh=1")).data.folders.includes("Linked"));
    assert.ok((await call("/api/pasted-images/open-folder", { folder: "Linked" })).status >= 400);
    assert.ok((await fetch(origin + "/api/pasted-thumbnail?filename=pasted%2FLinked%2Funlisted.png")).status >= 400);
    assert.equal(openedFolders.length, 2);
    assert.equal(mock.calls.length, count);
    assert.ok(mock.calls.every(({ path }) => !/^\/lmstudio\/pasted?-/.test(path)));
    mock.uploads.delete(uploaded.name);
    assert.equal((await call("/api/generate", settings({ panel: "i2i", gridEnabled: false, source: uploaded.name }))).status, 404);
  } finally {
    app.close(); app.closeAllConnections(); for (const socket of mock.sockets) socket.destroy(); mock.server.close(); mock.server.closeAllConnections();
  }
});
