import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EDIT_DEFAULTS } from "../klein.mjs";
import { createApp } from "../server.mjs";
import { createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

test("configured input folders keep content hashes and resolve preview sources", async () => {
  const directory = await mkdtemp(join(tmpdir(), "framefield-storage-inputs-"));
  const input = join(directory, "input");
  const progress = join(directory, "onboarding.json");
  await mkdir(input);
  const editFolder = "Workspace/Edit inputs", videoFolder = "Video/Frames";
  await writeFile(progress, JSON.stringify({
    stage: "complete", storage: { tabs: { edit: { inputFolder: editFolder }, video: { inputFolder: videoFolder } } },
  }));
  const mock = createMockComfy();
  await once(mock.server.listen(0, "127.0.0.1"), "listening");
  const app = createApp({
    comfyUrl: `http://127.0.0.1:${mock.server.address().port}`,
    setupProgressFile: progress,
    resolveStoragePaths: async () => ({ input }),
  });
  await once(app.listen(0, "127.0.0.1"), "listening");
  const origin = `http://127.0.0.1:${app.address().port}`;
  const bytes = makePng(64, 96);
  const upload = async (path) => {
    const response = await fetch(origin + path, { method: "POST", headers: { "Content-Type": "image/png" }, body: bytes });
    assert.equal(response.status, 200);
    return response.json();
  };
  try {
    const edit = await upload("/api/upload?panel=edit&subfolder=Ignored");
    const prepared = await upload("/api/upload");
    assert.match(prepared.name, /^arcshift-[a-f0-9]{64}\.png$/);
    assert.equal(edit.name, `${editFolder}/${prepared.name}`);
    const oldName = prepared.name.replace(/^arcshift-/, "workflow-studio-");
    const oldReference = `${editFolder}/${oldName}`;
    const oldUpload = new FormData();
    oldUpload.set("image", new Blob([bytes], { type: "image/png" }), oldName);
    oldUpload.set("subfolder", editFolder);
    oldUpload.set("type", "input");
    const storedOldInput = await fetch(`http://127.0.0.1:${mock.server.address().port}/upload/image`, { method: "POST", body: oldUpload });
    assert.equal(storedOldInput.status, 200);
    await storedOldInput.json();
    const editView = await fetch(origin + `/api/input?${new URLSearchParams({ filename: edit.name })}`);
    assert.equal(editView.status, 200);
    assert.deepEqual(Buffer.from(await editView.arrayBuffer()), bytes);
    const generated = await fetch(origin + "/api/generate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...EDIT_DEFAULTS, panel: "edit", source: oldReference, prompt: "Brighten the subject." }),
    });
    const job = await generated.json();
    assert.equal(generated.status, 200, job.error);
    const editJob = mock.jobs.get(job.id);
    assert.equal(editJob.graph.source.inputs.image, oldReference);
    editJob.status = "approval";
    const review = await fetch(origin + `/api/jobs/${job.id}`).then((response) => response.json());
    const comparison = new URL(review.sourceImage, origin);
    assert.equal(comparison.searchParams.get("filename"), oldName);
    assert.equal(comparison.searchParams.get("subfolder"), editFolder);
    assert.equal((await fetch(comparison)).status, 200);
    comparison.searchParams.set("subfolder", "Ignored");
    assert.equal((await fetch(comparison)).status, 400);

    const frame = await upload("/api/post-upload?kind=image&panel=video");
    assert.equal(frame.name, `${videoFolder}/${prepared.name}`);
    const enhanced = await upload("/api/post-upload?kind=image&panel=video&purpose=enhance");
    assert.equal(enhanced.name, prepared.name);
    assert.equal(enhanced.type, "temp");
  } finally {
    for (const server of [app, mock.server]) {
      const closed = once(server, "close"); server.close(); server.closeAllConnections(); await closed;
    }
    await rm(progress, { force: true });
    await rm(join(directory, "workspace.json"), { force: true });
    await rmdir(input);
    await rmdir(directory);
  }
});
