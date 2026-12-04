import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../server.mjs";
import { createMockComfy } from "./mock-comfy.mjs";

test("RefMod deletion removes only a listed local file when the queue is idle", async () => {
  const root = await mkdtemp(join(tmpdir(), "studio-refmod-delete-"));
  const models = join(root, "models"), library = join(models, "refmods", "characters");
  const userDirectory = join(root, "User", "refmods"), userLibrary = join(userDirectory, "characters");
  const target = join(library, "Selected.safetensors"), other = join(library, "Other.safetensors"), outside = join(root, "Outside.safetensors");
  const userTarget = join(userLibrary, "Project.safetensors");
  await Promise.all([library, userLibrary].map((path) => mkdir(path, { recursive: true })));
  await Promise.all([target, userTarget, other, outside].map((path) => writeFile(path, "test fixture")));
  const mock = createMockComfy({ pruna: { refmods: [
    { name: "characters/Project", kind: "image", path: userTarget },
    { name: "characters/Selected", kind: "image", path: target },
    { name: "characters/Other", kind: "image", path: other },
    { name: "Outside", kind: "image", path: outside },
    { name: "../Outside", kind: "image", path: outside },
  ] } });
  mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
  const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}`, refmodModelsDirectory: models, refmodUserDirectory: userDirectory });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const origin = `http://127.0.0.1:${app.address().port}`;
  const remove = (name, headers = {}) => fetch(`${origin}/api/pruna/refmods/delete`, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ name }),
  });
  try {
    assert.equal((await remove("characters/Selected", { Origin: "https://example.com" })).status, 403);
    assert.equal((await remove("Outside")).status, 403);
    assert.equal((await remove("../Outside")).status, 403);
    mock.jobs.set("busy", { status: "running" });
    assert.equal((await remove("characters/Selected")).status, 409);
    assert.equal((await remove("characters/Project")).status, 409);
    assert.equal(await readFile(target, "utf8"), "test fixture");
    assert.equal(await readFile(userTarget, "utf8"), "test fixture");
    mock.jobs.delete("busy");
    const removed = await remove("characters/Project");
    assert.equal(removed.status, 200, await removed.clone().text());
    assert.deepEqual(await removed.json(), { deleted: "characters/Project" });
    await assert.rejects(readFile(userTarget), { code: "ENOENT" });
    assert.equal(await readFile(target, "utf8"), "test fixture");
    assert.equal((await remove("characters/Project")).status, 404);
    assert.equal((await remove("characters/Selected")).status, 200);
    await assert.rejects(readFile(target), { code: "ENOENT" });
    for (const path of [other, outside]) assert.equal(await readFile(path, "utf8"), "test fixture");
  } finally {
    app.close(); app.closeAllConnections(); mock.server.close(); mock.server.closeAllConnections();
    await Promise.all([target, userTarget, other, outside].map((path) => rm(path, { force: true })));
    for (const directory of [userLibrary, userDirectory, join(root, "User"), library, join(models, "refmods"), models, root]) await rmdir(directory);
  }
});
