import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { installNodePackages, NODE_PACKAGE_SOURCES } from "../onboarding-node-install.mjs";

const windows = { skip: process.platform !== "win32" };
const packageId = "YANC_LMStudio";

async function fixture(t) {
  assert.doesNotMatch(tmpdir(), /^z:/i);
  const temp = await realpath(tmpdir());
  const directory = await mkdtemp(join(temp, "framefield-node-test-"));
  const python = join(directory, "python_embeded", "python.exe");
  const root = join(directory, "ComfyUI", "custom_nodes");
  await mkdir(dirname(python));
  await writeFile(python, "Test stub. The installer must not execute it.");
  await mkdir(root, { recursive: true });
  t.after(async () => {
    const target = await realpath(directory);
    assert.equal(dirname(target), temp);
    await rm(target, { recursive: true, force: true });
  });
  return { directory, python, root };
}

test("preserves already installed node directories and their aliases", windows, async (t) => {
  const installation = await fixture(t);
  const alias = join(installation.root, "ComfyUI-PlagueKind-Nodes-main");
  await mkdir(alias);
  await writeFile(join(alias, "keep.py"), "");
  const unexpected = () => assert.fail("Existing node was touched");
  assert.deepEqual(await installNodePackages(installation, ["plaguekind-nodes", "plaguekind-nodes"], { fetchFile: unexpected, execute: unexpected }),
    [{ id: "plaguekind-nodes", status: "present" }]);
  assert.deepEqual(await readdir(alias), ["keep.py"]);
  assert.deepEqual(await readdir(installation.root), ["ComfyUI-PlagueKind-Nodes-main"]);
});

test("rejects unlisted node packages and linked roots before accessing an archive", windows, async (t) => {
  const installation = await fixture(t);
  const unexpected = () => assert.fail("The installer fetched a source");
  await assert.rejects(installNodePackages(installation, ["https://example.test/node.zip"], { fetchFile: unexpected }), /workflow node package/);
  const target = join(installation.directory, "other");
  const base = join(installation.directory, "different-ComfyUI");
  await mkdir(target);
  await mkdir(base);
  const customNodesDirectory = join(base, "custom_nodes");
  await symlink(target, customNodesDirectory, "junction");
  await assert.rejects(installNodePackages({ ...installation, customNodesDirectory }, [packageId], { fetchFile: unexpected }), /without symbolic links/);
  assert.deepEqual(await readdir(target), []);
});

test("cleans up an invalid archive and serializes installs for the same Python", windows, async (t) => {
  const installation = await fixture(t);
  const fetchStarted = Promise.withResolvers(), fetchFinish = Promise.withResolvers();
  const pack = NODE_PACKAGE_SOURCES[packageId];
  const first = installNodePackages(installation, [packageId], {
    fetchFile: async (url, options) => {
      assert.equal(url.href, pack.archiveUrl);
      assert.equal(options.redirect, "error");
      fetchStarted.resolve();
      await fetchFinish.promise;
      return new Response(Buffer.alloc(pack.bytes));
    },
    execute: () => assert.fail("An unverified archive was unpacked"),
  });
  await fetchStarted.promise;
  try {
    await assert.rejects(installNodePackages(installation, [packageId], { fetchFile: () => assert.fail("Second fetch started") }), {
      message: "Arcshift is already installing nodes in this ComfyUI.",
      status: 409,
    });
  } finally { fetchFinish.resolve(); }
  assert.deepEqual(await first, [{ id: packageId, status: "failed", error: "The node archive did not match the published version." }]);
  assert.deepEqual(await readdir(installation.root), []);
  assert.deepEqual(await readdir(dirname(installation.root)), ["custom_nodes"]);
});
