import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createOnboardingDownloads } from "../onboarding-downloads.mjs";

const temp = await realpath(tmpdir());
const vae = {
  id: "fixture-vae", folder: "vae", filename: "fixture.safetensors", bytes: 10,
  sourceUrl: "https://huggingface.co/Example/Model/blob/main/fixture.safetensors",
};

async function fixture(t, fetchFile) {
  const directory = await mkdtemp(join(temp, "framefield-download-test-"));
  const downloads = createOnboardingDownloads({ fetchFile });
  t.after(async () => {
    await downloads.close();
    const target = await realpath(directory);
    assert.equal(dirname(target), temp);
    await rm(target, { recursive: true, force: true });
  });
  return { directory, downloads };
}

async function until(read, matches) {
  for (let attempt = 0; attempt < 250; attempt++) {
    const value = read();
    if (matches(value)) return value;
    await delay(20);
  }
  assert.fail(`Download did not reach expected state: ${JSON.stringify(read())}`);
}

test("downloads a verified stream and publishes it without replacing a concurrent file", async (t) => {
  const token = process.env.HF_TOKEN;
  process.env.HF_TOKEN = "hf_download_test";
  t.after(() => {
    if (token === undefined) delete process.env.HF_TOKEN;
    else process.env.HF_TOKEN = token;
  });
  const gatedVae = { ...vae, requiresAuthentication: true };
  const urls = [];
  const flush = Promise.withResolvers();
  const { directory, downloads } = await fixture(t, async (url, options) => {
    urls.push(url.href);
    assert.equal(options.redirect, "manual");
    if (url.hostname === "huggingface.co") {
      assert.equal(options.headers?.Authorization, "Bearer hf_download_test");
      return Response.redirect("https://cas-bridge.xethub.hf.co/fixture", 302);
    }
    assert.equal(options.headers, undefined);
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from("1234"));
        return flush.promise.then(() => {
          controller.enqueue(Buffer.from("567890"));
          controller.close();
        });
      },
    }));
  });
  const model = join(directory, "vae", vae.filename);
  await downloads.start(directory, [gatedVae]);
  await downloads.start(directory, [gatedVae]);
  try {
    await until(() => downloads.get(vae.id), (state) => state?.progress === 40);
    await assert.rejects(readFile(model), { code: "ENOENT" });
    await writeFile(model, "installed while downloading");
  } finally { flush.resolve(); }
  await until(() => downloads.get(vae.id), (state) => state?.downloadStatus === "complete");
  assert.deepEqual(urls, [
    "https://huggingface.co/Example/Model/resolve/main/fixture.safetensors",
    "https://cas-bridge.xethub.hf.co/fixture",
  ]);
  assert.equal(await readFile(model, "utf8"), "installed while downloading");
  assert.deepEqual(await readdir(dirname(model)), [vae.filename]);
});

test("video tracking checkpoints go to models/checkpoints and use the same size checks", async (t) => {
  const content = Buffer.from("0123456789");
  const { directory, downloads } = await fixture(t, async () => new Response(content));
  const sam = { ...vae, id: "sam3.1", folder: "checkpoints", filename: "sam3.1_multiplex_fp16.safetensors" };
  await downloads.start(directory, [sam]);
  await until(() => downloads.get(sam.id), (state) => state?.downloadStatus === "complete");
  assert.deepEqual(await readFile(join(directory, sam.folder, sam.filename)), content);
});

test("partial and disallowed downloads never install, and a verified retry does", async (t) => {
  let response = () => Response.redirect("https://example.invalid/untrusted", 302);
  const calls = [];
  const { directory, downloads } = await fixture(t, async (url) => {
    calls.push(url.href);
    return response();
  });
  const model = join(directory, "vae", vae.filename);
  const failed = () => until(() => downloads.get(vae.id), (state) => state?.downloadStatus === "failed");
  await downloads.start(directory, [vae]);
  assert.match((await failed()).downloadError, /unsupported download host/i);
  assert.equal(calls.length, 1);
  response = () => new Response(Buffer.from("too short"));
  await downloads.start(directory, [vae]);
  assert.match((await failed()).downloadError, /incomplete/i);
  assert.deepEqual(await readdir(dirname(model)), []);
  response = () => new Response(Buffer.from("1234567890"));
  await downloads.start(directory, [vae]);
  assert.equal((await until(() => downloads.get(vae.id), (state) => state?.downloadStatus === "complete")).progress, 100);
  assert.equal(await readFile(model, "utf8"), "1234567890");
  assert.deepEqual(await readdir(dirname(model)), [vae.filename]);
});

test("a linked model root works while nested links cannot redirect writes", async (t) => {
  let requested = false;
  const { directory, downloads } = await fixture(t, async () => {
    requested = true;
    return new Response(Buffer.from("1234567890"));
  });
  const library = join(directory, "library");
  const configured = join(directory, "models");
  const unrelated = join(directory, "unrelated");
  await mkdir(library);
  await mkdir(unrelated);
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await symlink(library, configured, linkType);
  await symlink(unrelated, join(library, "vae"), linkType);
  const other = { ...vae, id: "linked-root", folder: "diffusion_models", filename: "Nested\\fixture.safetensors" };
  await downloads.start(configured, [vae]);
  const failed = await until(() => downloads.get(vae.id), (state) => state?.downloadStatus === "failed");
  assert.match(failed.downloadError, /linked subfolders/i);
  assert.equal(requested, false);
  assert.deepEqual(await readdir(unrelated), []);
  await downloads.start(configured, [other]);
  await until(() => downloads.get(other.id), (state) => state?.downloadStatus === "complete");
  assert.equal(await readFile(join(library, "diffusion_models", "Nested", vae.filename), "utf8"), "1234567890");
});

test("closing the worker aborts active transfers and removes their partial files", async (t) => {
  const { directory, downloads } = await fixture(t, async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from("1234")); },
  })));
  await downloads.start(directory, [vae]);
  await until(() => downloads.get(vae.id), (state) => state?.progress === 40);
  await downloads.close();
  assert.equal(downloads.get(vae.id).downloadStatus, "failed");
  assert.deepEqual(await readdir(join(directory, "vae")), []);
});
