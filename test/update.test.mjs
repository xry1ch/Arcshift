import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { updateFixture } from "./update-fixture.mjs";

test("installs only the selected GitHub release in a portable copy and preserves User and the running UI", async (t) => {
  const fixture = await updateFixture();
  t.after(fixture.cleanup);
  const { root, version, origin, mock, requests } = fixture;
  const details = () => fetch(origin + "/api/update?details").then(r => r.json());
  const install = (target = version) => fetch(origin + "/api/update", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: target }),
  });
  const read = name => readFile(join(root, name), "utf8");
  const user = await read("User/onboarding.json");
  const app = await read("public/app.js");
  assert.match((await details()).latest.notes, /Save workspace/);
  assert.equal((await install("0.0.1")).status, 409);
  await mkdir(join(root, ".git"));
  assert.match((await details()).blocked, /Git/);
  assert.equal((await install()).status, 409);
  await rename(join(root, ".git"), join(root, "dummy"));
  mock.jobs.set("queued", { status: "queued" });
  assert.equal((await install()).status, 409);
  mock.jobs.clear();
  assert.equal(requests.length, 1);
  fixture.addFile("public/../escape.js");
  assert.equal((await install()).status, 500);
  assert.equal(await read("public/app.js"), app);
  // Fail after app.js has been replaced and verify rollback before retrying.
  await mkdir(join(root, "public/zz-blocked.js"));
  fixture.addFile("public/zz-blocked.js");
  assert.equal((await install()).status, 500);
  assert.equal(await read("public/app.js"), app);
  assert.notEqual(JSON.parse(await read("package.json")).version, version);
  fixture.addFile("");
  const attempts = await Promise.all([install(), install()]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
  assert.match(requests.at(-1), /^https:\/\/codeload.github.com\/xry1ch\/Arcshift\/zip\/refs\/tags\/v/);
  assert.equal(await read("public/app.js"), app + "\n// updated");
  assert.equal(JSON.parse(await read("package.json")).version, version);
  assert.equal(await read("User/onboarding.json"), user);
  assert.equal(await (await fetch(origin + "/app.js")).text(), app);
  assert.equal((await details()).restartRequired, true);
  assert.equal((await install()).status, 409);
});
