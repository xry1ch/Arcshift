import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createGitHubReleaseCheck } from "../github-releases.mjs";
import { createApp } from "../server.mjs";
import { APP_REPOSITORY, APP_VERSION } from "../server-version.mjs";

const repository = { type: "git", url: "https://github.com/example/Artwork.git" };
const release = (tag, flags = {}) => Response.json({ tag_name: tag, draft: false, prerelease: false, ...flags });
const makeCheck = (fetchRelease, options) => createGitHubReleaseCheck({ repository, version: "1.9.9", fetchRelease, ...options });

test("compares versions numerically and uses the configured repository for release notes", async () => {
  const checker = makeCheck(async (url, options) => {
    assert.equal(url, "https://api.github.com/repos/example/Artwork/releases/latest");
    assert.equal(options.headers.Accept, "application/vnd.github+json");
    return release("v1.10.0", { html_url: "https://example.com/other" });
  });
  assert.equal(checker.repositoryUrl, "https://github.com/example/Artwork");
  assert.deepEqual(await checker.check(), { version: "1.10.0", url: "https://github.com/example/Artwork/releases/tag/v1.10.0" });
});

test("ignores equal, older, draft, prerelease and non-version tags", async () => {
  for (const [tag, flags] of [
    ["v1.9.9"], ["v1.9.9+build.2"], ["v1.8.12"], ["v2.0.0", { draft: true }],
    ["v2.0.0", { prerelease: true }], ["v2.0.0-rc.1"], ["latest"],
  ]) {
    assert.equal(await makeCheck(async () => release(tag, flags)).check(), null, tag);
  }
  const stable = makeCheck(async () => release("1.0.0"), { version: "1.0.0-beta.1" });
  assert.equal((await stable.check()).version, "1.0.0");
});

test("shares a check, caches success, and retries transient failures", async () => {
  let clock = 0;
  let requests = 0;
  const checker = makeCheck(async () => {
    requests += 1;
    if (requests === 1) return release("v2.0.0");
    if (requests === 2) throw new Error("Offline");
    return release("v2.1.0");
  }, { now: () => clock });
  const first = await Promise.all([checker.check(), checker.check()]);
  assert.deepEqual(first.map((entry) => entry.version), ["2.0.0", "2.0.0"]);
  clock += 5 * 60 * 60_000;
  assert.equal((await checker.check()).version, "2.0.0");
  assert.equal(requests, 1);
  clock += 60 * 60_000;
  assert.equal((await checker.check()).version, "2.0.0");
  assert.equal(requests, 2);
  assert.equal((await checker.check()).version, "2.0.0");
  assert.equal(requests, 2);
  clock += 10 * 60_000;
  assert.equal((await checker.check()).version, "2.1.0");
  assert.equal(requests, 3);
});

test("a private repository or one without releases yields no update and keeps its link", async () => {
  let requests = 0;
  const checker = makeCheck(async () => {
    requests += 1;
    return new Response(null, { status: 404 });
  });
  assert.equal(await checker.check(), null);
  assert.equal(await checker.check(), null);
  assert.equal(requests, 1);
  assert.equal(checker.repositoryUrl, "https://github.com/example/Artwork");
});

test("manual retry bypasses an offline result and shows notes for an already installed release", async () => {
  let online = false;
  const checker = makeCheck(async () => online ? release("v1.9.9", { body: "## Improvements" }) : new Response(null, { status: 503 }));
  assert.equal(await checker.check(), null);
  assert.equal(checker.failed, true);
  online = true;
  assert.equal(await checker.check(true), null);
  assert.equal(checker.failed, false);
  assert.equal(checker.latest.notes, "## Improvements");
  assert.equal(checker.latest.newer, false);
});

test("local update and GitHub routes use the repository from package.json", async (t) => {
  const repositoryUrl = APP_REPOSITORY.url.replace(/\.git$/, "");
  const tag = `v${Number(APP_VERSION.split(".")[0]) + 1}.0.0`;
  const server = createApp({ releaseFetch: async () => release(tag) });
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server.listen(0, "127.0.0.1"), "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const link = await fetch(origin + "/github", { redirect: "manual" });
  assert.equal(link.status, 302);
  assert.equal(link.headers.get("location"), repositoryUrl);
  const update = await fetch(origin + "/api/update");
  assert.equal(update.status, 200);
  assert.deepEqual(await update.json(), {
    update: { version: tag.slice(1), url: `${repositoryUrl}/releases/tag/${tag}` },
  });
});
