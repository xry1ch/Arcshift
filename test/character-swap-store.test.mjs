import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createCharacterSwapStore } from "../character-swap-store.mjs";
import { pngAsset } from "../images.mjs";
import { makePng } from "./png.mjs";

const upload = (bytes) => ({ data: `data:image/png;base64,${bytes.toString("base64")}` });
const cover = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABf/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AI0AoHf/2Q==";

const photoIds = ({ images }) => images.map(({ id }) => id);
function mosaicFile(directory, profile, version = "mosaic-v2") {
  const hash = createHash("sha256").update(JSON.stringify([version, ...photoIds(profile)])).digest("hex");
  return join(directory, "mosaics", `${profile.id}-${hash}.png`);
}

async function libraryFixture(t) {
  const tmp = await realpath(tmpdir());
  const directory = await mkdtemp(join(tmp, "workflow-studio-character-swap-"));
  t.after(async () => {
    const target = await realpath(directory);
    assert.equal(dirname(target), tmp);
    await rm(target, { recursive: true, force: true });
  });
  return { directory, store: createCharacterSwapStore(directory) };
}

test("Character Swap keeps local photos ordered across edits, restart and deletion", async (t) => {
  const { directory, store } = await libraryFixture(t);
  const shared = makePng(320, 480), second = makePng(480, 320), other = makePng(240, 240), replacement = makePng(323, 240);
  const create = (name, images) => store.update({ action: "create", profile: { name, images: images.map(upload) } });
  assert.deepEqual(await store.read(), { profiles: [] });
  await Promise.all([create("  Dahlia  ", [shared, second]), create("Aster", [shared, other])]);
  const { profiles } = await store.read();
  assert.equal(profiles.length, 2);
  const dahlia = profiles.find(({ name }) => name === "Dahlia"), aster = profiles.find(({ name }) => name === "Aster");
  assert.match(dahlia.revision, /^[a-f0-9]{64}$/);
  assert.equal(dahlia.images[0].id, aster.images[0].id);
  assert.equal(dahlia.images[0].url, `/api/character-swap/image?profileId=${dahlia.id}&photoId=${dahlia.images[0].id}`);
  assert.deepEqual(await store.image(dahlia.id, dahlia.images[0].id), shared);
  const firstMosaicPath = mosaicFile(directory, dahlia);
  const firstMosaic = await readFile(firstMosaicPath);
  const { width, height } = pngAsset(firstMosaic, 1);
  assert.deepEqual([width, height], [800, 480]);
  await unlink(firstMosaicPath);
  const oldMosaicPath = mosaicFile(directory, dahlia, "mosaic-v1");
  await writeFile(oldMosaicPath, makePng(320, 320));
  const reopened = createCharacterSwapStore(directory);
  const restored = await Promise.all([reopened.resolve(dahlia.id), reopened.resolve(dahlia.id, photoIds(dahlia))]);
  for (const result of restored) assert.deepEqual(result, { profile: dahlia, mosaic: firstMosaic });
  assert.deepEqual(await readFile(firstMosaicPath), firstMosaic);
  await assert.rejects(lstat(oldMosaicPath), { code: "ENOENT" });
  await assert.rejects(create("dahlia", [shared, other]), { status: 409 });
  await assert.rejects(store.update({ action: "edit", id: dahlia.id, profile: { name: dahlia.name, images: [
    { id: dahlia.images[0].id }, { id: aster.images[1].id },
  ] } }), { status: 400 });
  await assert.rejects(store.image(dahlia.id, aster.images[1].id), { status: 404 });

  await store.update({ action: "edit", id: dahlia.id, revision: dahlia.revision, profile: { name: "Dahlia new", images: [
    upload(replacement), { id: dahlia.images[0].id },
  ] } });
  const restarted = createCharacterSwapStore(directory);
  const { profile, mosaic } = await restarted.resolve(dahlia.id);
  assert.equal(profile.name, "Dahlia new");
  assert.equal(profile.id, dahlia.id);
  assert.notEqual(profile.revision, dahlia.revision);
  assert.equal((await store.find(dahlia.id)).revision, profile.revision);
  const { profiles: saved } = JSON.parse(await readFile(join(directory, "profiles.json"), "utf8"));
  assert.ok(saved.every((item) => !Object.hasOwn(item, "revision")));
  const stale = { status: 409, message: /Reopen it/ };
  await assert.rejects(restarted.update({ action: "edit", id: dahlia.id, revision: dahlia.revision, profile: { name: dahlia.name } }), stale);
  await assert.rejects(restarted.update({ action: "delete", id: dahlia.id, revision: dahlia.revision }), stale);
  assert.equal(profile.images[0].width, 323);
  assert.deepEqual(await restarted.image(dahlia.id, profile.images[0].id), replacement);
  assert.deepEqual(await restarted.image(dahlia.id, profile.images[1].id), shared);
  await assert.rejects(restarted.resolve(dahlia.id, photoIds(dahlia)), { status: 409 });
  await assert.rejects(lstat(firstMosaicPath), { code: "ENOENT" });
  const editedMosaicPath = mosaicFile(directory, profile);
  assert.deepEqual(await readFile(editedMosaicPath), mosaic);
  const photoFile = (id) => join(directory, "photos", `${id}.png`);
  await assert.rejects(lstat(photoFile(dahlia.images[1].id)), { code: "ENOENT" });

  const reorderedIds = photoIds(profile).reverse();
  await restarted.update({ action: "edit", id: dahlia.id, revision: profile.revision,
    profile: { name: profile.name, images: reorderedIds.map((id) => ({ id })) } });
  const reordered = await restarted.resolve(dahlia.id, reorderedIds);
  assert.deepEqual(photoIds(reordered.profile), reorderedIds);
  assert.notDeepEqual(reordered.mosaic, mosaic);
  const reorderedPath = mosaicFile(directory, reordered.profile);
  await assert.rejects(lstat(editedMosaicPath), { code: "ENOENT" });
  assert.deepEqual(await readFile(reorderedPath), reordered.mosaic);

  await restarted.update({ action: "delete", id: dahlia.id, revision: reordered.profile.revision });
  await assert.rejects(restarted.resolve(dahlia.id), { status: 404 });
  await assert.rejects(lstat(reorderedPath), { code: "ENOENT" });
  await assert.rejects(lstat(photoFile(profile.images[0].id)), { code: "ENOENT" });
  assert.deepEqual(await restarted.image(aster.id, aster.images[0].id), shared);
  const damagedPath = photoFile(aster.images[1].id);
  const asterMosaicPath = mosaicFile(directory, aster);
  const asterMosaic = await readFile(asterMosaicPath);
  await writeFile(damagedPath, replacement);
  await assert.rejects(restarted.image(aster.id, aster.images[1].id), { status: 409 });
  assert.deepEqual((await restarted.resolve(aster.id)).mosaic, asterMosaic);
  await unlink(asterMosaicPath);
  await assert.rejects(restarted.resolve(aster.id), { status: 409 });
  const repair = { action: "edit", id: aster.id, profile: { name: aster.name, images: [{ id: aster.images[0].id }, upload(other)] } };
  await restarted.update(repair);
  assert.deepEqual((await restarted.resolve(aster.id)).mosaic, asterMosaic);
  assert.equal((await restarted.find(aster.id)).revision, aster.revision);

  const linkTarget = join(directory, "outside-photos");
  await mkdir(linkTarget);
  await unlink(damagedPath);
  await symlink(linkTarget, damagedPath, "junction");
  await assert.rejects(restarted.update(repair), { status: 409 });
  assert.equal((await lstat(damagedPath)).isSymbolicLink(), true);
});

test("Character presets keep the original library intact and isolate saved photos, modes and revisions", async (t) => {
  const { directory, store } = await libraryFixture(t);
  const photos = [makePng(288, 320), makePng(336, 400), makePng(258, 256)];
  const create = (name, parentId, images = photos, identityMode = "individual") =>
    store.update({ action: "create", parentId, profile: { name, identityMode, images: images.map(upload) } });
  await create("A");
  const { profiles: [a, b] } = await create("B");
  const file = join(directory, "profiles.json"), original = await readFile(file);
  const reversed = [photos[2], photos[0]];
  await Promise.all([create("Day", a.id, reversed), create("Night", a.id, photos, "mosaic"), create("Day", b.id)]);
  const reopened = createCharacterSwapStore(directory);
  const { profiles } = await reopened.read();
  assert.equal(profiles.length, 2);
  const [day, night] = profiles[0].presets;
  assert.deepEqual(profiles[0], { ...a, presets: [day, night] });
  assert.notEqual(day.id, profiles[1].presets[0].id);
  assert.deepEqual(await reopened.find(day.id), day);
  assert.deepEqual(await reopened.resolve(day.id, photoIds(day), "individual"), { profile: day, photos: reversed });
  assert.deepEqual((await reopened.resolve(a.id)).photos, photos);
  assert.ok((await reopened.resolve(night.id)).mosaic);
  assert.deepEqual(await reopened.image(day.id, day.images[0].id), reversed[0]);
  assert.equal(new URL(day.images[0].url, "http://localhost").searchParams.get("profileId"), day.id);
  await assert.rejects(reopened.image(day.id, a.images[1].id), { status: 404 });
  await assert.rejects(reopened.resolve(day.id, photoIds(night)), { status: 409 });
  await assert.rejects(reopened.resolve(day.id, photoIds(day), "mosaic"), { status: 409 });
  await assert.rejects(create("day", a.id), { status: 409 });
  await assert.rejects(create("Original", a.id), { status: 400 });
  await assert.rejects(create("Nested", day.id), { status: 400 });
  await assert.rejects(create("Escape", "../"), { status: 400 });
  await assert.rejects(reopened.find(day.id.replace(a.id, b.id)), { status: 404 });
  await assert.rejects(reopened.find(day.id + ".extra"), { status: 400 });
  const edit = { action: "edit", id: day.id, revision: day.revision, profile: { name: "Sunrise", cover } };
  const { profiles: [edited] } = await reopened.update(edit);
  assert.equal(edited.presets[0].cover, cover);
  assert.deepEqual(edited.presets[1], night);
  await assert.rejects(reopened.update(edit), { status: 409 });
  await assert.rejects(reopened.update({ action: "delete", id: a.id, revision: a.revision,
    presetRevisions: [day.revision, night.revision] }), { status: 409 });
  await reopened.update({ action: "delete", id: night.id, revision: night.revision });
  await assert.rejects(reopened.find(night.id), { status: 404 });
  assert.deepEqual((await reopened.resolve(day.id)).photos, reversed);
  assert.deepEqual(await readFile(file), original);
  await reopened.update({ action: "delete", id: a.id, revision: a.revision, presetRevisions: [edited.presets[0].revision] });
  await assert.rejects(reopened.find(day.id), { status: 404 });
  assert.deepEqual((await reopened.read()).profiles, [profiles[1]]);
  assert.deepEqual((await reopened.resolve(profiles[1].presets[0].id)).photos, photos);
  await assert.rejects(lstat(join(directory, "presets", a.id, "photos", day.images[0].id + ".png")), { code: "ENOENT" });
});

test("Character Swap rejects invalid photos and preserves an unreadable library", async (t) => {
  const { directory, store } = await libraryFixture(t);
  const first = upload(makePng(320, 480)), second = upload(makePng(480, 320));
  const create = (images) => store.update({ action: "create", profile: { name: "Dahlia", images } });
  for (const images of [[first], Array(7).fill(first), [first, first], [first, { data: "data:image/svg+xml;base64,YQ==" }],
    [first, upload(makePng(1025, 16))], [first, { data: `${second.data}!` }]]) await assert.rejects(create(images), { status: 400 });
  const metadata = join(directory, "profiles.json");
  await assert.rejects(lstat(metadata), { code: "ENOENT" });
  await writeFile(metadata, "{incomplete");
  await assert.rejects(store.read(), { status: 500 });
  await assert.rejects(create([first, second]), { status: 500 });
  assert.equal(await readFile(metadata, "utf8"), "{incomplete");
});

test("Character Swap avatar and name edits reuse the identity mosaic and preserve original photos", async (t) => {
  const { directory, store } = await libraryFixture(t);
  const photos = [makePng(320, 480), makePng(480, 320)];
  const { profiles: [legacy] } = await store.update({ action: "create", profile: { name: "Dahlia", images: photos.map(upload) } });
  const legacyRevision = createHash("sha256").update(JSON.stringify([legacy.name, ...legacy.images.map(({ id }) => id)])).digest("hex");
  assert.equal(legacy.revision, legacyRevision);
  assert.equal(legacy.cover, undefined);
  const path = mosaicFile(directory, legacy);
  const mosaic = await readFile(path);
  const savedAt = new Date("2024-01-01T00:00:00Z");
  await utimes(path, savedAt, savedAt);

  const edit = (revision, data) => store.update({ action: "edit", id: legacy.id, revision, profile: { name: legacy.name, ...data } });
  await assert.rejects(edit(legacy.revision, { coverSource: cover, coverCrop: { x: 0.4, y: 0.5, zoom: 2 } }), { status: 400 });
  await assert.rejects(edit(legacy.revision, { cover, coverSource: cover, coverCrop: { x: 2, y: 0.5, zoom: 2 } }), { status: 400 });
  const avatar = { cover, coverSource: cover, coverCrop: { x: 0.4, y: 0.5, zoom: 2 } };
  const { profiles: [updated] } = await edit(legacy.revision, avatar);
  assert.notEqual(updated.revision, legacy.revision);
  assert.deepEqual(updated, { ...legacy, ...avatar, revision: updated.revision });
  assert.deepEqual((await edit(updated.revision, {})).profiles[0], updated);

  const restarted = createCharacterSwapStore(directory);
  assert.deepEqual(await restarted.resolve(legacy.id), { profile: updated, mosaic });
  const { profiles: [cleared] } = await restarted.update({ action: "edit", id: legacy.id, revision: updated.revision, profile: { name: legacy.name, cover: null } });
  assert.deepEqual(cleared, legacy);
  const { profiles: [renamed] } = await restarted.update({ action: "edit", id: legacy.id, revision: cleared.revision, profile: { name: "Dahlia renamed" } });
  assert.deepEqual(await restarted.resolve(legacy.id), { profile: renamed, mosaic });
  assert.equal((await lstat(path)).mtime.getTime(), savedAt.getTime());
  for (const [index, { id }] of renamed.images.entries()) assert.deepEqual(await restarted.image(legacy.id, id), photos[index]);
});

test("Character Swap remembers how each profile sends its identity photos", async (t) => {
  const { directory, store } = await libraryFixture(t);
  const photos = [makePng(320, 480), makePng(480, 320)];
  const { profiles: [mosaic] } = await store.update({ action: "create", profile: { name: "Dahlia", images: photos.map(upload) } });
  const metadataPath = join(directory, "profiles.json");
  const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
  delete metadata.profiles[0].identityMode;
  await writeFile(metadataPath, JSON.stringify(metadata));

  const reopened = createCharacterSwapStore(directory);
  assert.deepEqual(await reopened.find(mosaic.id), mosaic);
  assert.equal(mosaic.identityMode, "mosaic");
  const cachedMosaic = await readFile(mosaicFile(directory, mosaic));
  const edit = (revision, identityMode) => reopened.update({ action: "edit", id: mosaic.id, revision,
    profile: { name: mosaic.name, identityMode } });
  await assert.rejects(edit(mosaic.revision, "unknown"), { status: 400 });
  const { profiles: [individual] } = await edit(mosaic.revision, "individual");
  assert.notEqual(individual.revision, mosaic.revision);
  const ids = photoIds(individual);
  const restarted = createCharacterSwapStore(directory);
  assert.deepEqual(await restarted.resolve(individual.id, ids, "individual"), { profile: individual, photos });
  await assert.rejects(restarted.resolve(individual.id, ids, "mosaic"), { status: 409 });
  await assert.rejects(edit(mosaic.revision, "mosaic"), { status: 409 });
  assert.equal((await edit(individual.revision, undefined)).profiles[0].identityMode, "individual");

  const { profiles: [updated] } = await edit(individual.revision, "mosaic");
  assert.deepEqual(await restarted.resolve(updated.id, ids, "mosaic"), { profile: updated, mosaic: cachedMosaic });
});
