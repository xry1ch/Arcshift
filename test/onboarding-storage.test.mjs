import assert from "node:assert/strict";
import { mkdir, mkdtemp, rmdir, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { storageDirectory, storageDisplayPath, storageFolders, storagePrefix, storageTask, validateStorage } from "../onboarding-storage.mjs";

test("storage defaults inherit the workflow settings and folder overrides are scoped by tab", () => {
  assert.deepEqual(validateStorage({}), { tabs: {}, galleryFolder: "" });
  const { tabs, galleryFolder } = validateStorage({
    tabs: { edit: { inputFolder: "Sources\\Edit", outputFolder: "Art/Approved/", prefix: "Edit " } },
    galleryFolder: "Images\\Photos",
  });
  assert.equal(galleryFolder, "Images/Photos");
  assert.equal(tabs.edit.inputFolder, "Sources/Edit");
  assert.equal(storagePrefix("ComfyUI", tabs.edit), "Art/Approved/Edit");
  assert.equal(storagePrefix("Workflow/default", { prefix: "Saved" }), "Workflow/Saved");
  assert.equal(storagePrefix("Workflow/default", { outputFolder: "Album" }), "Album/default");
  assert.equal(storagePrefix("Workflow/default"), "Workflow/default");
  assert.equal(storageTask("pruna", "edit"), "edit");
  assert.equal(storageTask("pruna", "t2i"), "generation");
  assert.equal(storageTask("character-swap"), "character");
});

test("storage disallows absolute and traversing paths and keeps prefixes separate from folders", () => {
  for (const galleryFolder of ["../gallery", "Inside/../gallery", "C:\\Gallery", "/Gallery", "folder/NUL"]) {
    assert.throws(() => validateStorage({ galleryFolder }), /relative subfolder/);
  }
  assert.throws(() => validateStorage({ tabs: { edit: { prefix: "folder/image" } } }), /file name/);
  assert.throws(() => validateStorage({ tabs: { generation: { inputFolder: "Photos" } } }), /text input/);
});

test("storage resolves configured root links and rejects links inside them", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "framefield-storage-"));
  const library = join(temporary, "library");
  const linkedRoot = join(temporary, "input");
  const nested = join(library, "gallery");
  const type = process.platform === "win32" ? "junction" : "dir";
  await mkdir(nested, { recursive: true });
  await symlink(library, linkedRoot, type);
  const linkedChild = join(library, "linked");
  await symlink(nested, linkedChild, type);
  t.after(async () => {
    await unlink(linkedChild); await unlink(linkedRoot);
    await rmdir(nested); await rmdir(library); await rmdir(temporary);
  });
  assert.equal(await storageDisplayPath(library + "/."), library);
  assert.equal(await storageDisplayPath(linkedRoot), library);
  assert.equal(await storageDisplayPath(join(linkedRoot, "linked")), join(linkedRoot, "linked"));
  assert.equal(await storageDirectory(linkedRoot, "gallery"), nested);
  assert.equal(await storageDirectory(linkedRoot, "future"), null);
  assert.equal(await storageDirectory(linkedRoot, "future", { allowMissing: true }), join(library, "future"));
  await assert.rejects(() => storageDirectory(linkedRoot, "linked"), /inside/);
  assert.deepEqual(await storageFolders(linkedRoot), ["gallery"]);
});

test("storage displays the configured destination even when the link target is missing", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "framefield-storage-"));
  const output = join(temporary, "output");
  const missing = "offline-library";
  const destination = join(temporary, missing);
  const windows = process.platform === "win32";
  await symlink(windows ? destination : missing, output, windows ? "junction" : "dir");
  t.after(async () => { await unlink(output); await rmdir(temporary); });

  assert.equal(await storageDisplayPath(output), destination);
  assert.equal(await storageDirectory(output), null);
});
