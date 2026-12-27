const CHECK_INTERVAL = 6 * 60 * 60_000;
const RETRY_INTERVAL = 10 * 60_000;
const GITHUB_REPOSITORY = /^(?:git\+)?https:\/\/github\.com\/([a-z0-9][a-z0-9-]*\/[\w-][\w.-]*?)(?:\.git)?\/?$/i;
const VERSION = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[\da-z-]+(?:\.[\da-z-]+)*)?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i;

function parseVersion(tag) {
  const match = typeof tag === "string" && VERSION.exec(tag);
  return match && { parts: match.slice(1, 4).map(BigInt), prerelease: Boolean(match[4]) };
}

function isNewer(latest, installed) {
  const changed = latest.parts.findIndex((part, index) => part !== installed.parts[index]);
  return changed === -1 ? installed.prerelease : latest.parts[changed] > installed.parts[changed];
}

export function createGitHubReleaseCheck({ repository, version, fetchRelease, now = Date.now }) {
  const slug = GITHUB_REPOSITORY.exec(repository?.url ?? repository ?? "")?.[1];
  const repositoryUrl = slug ? `https://github.com/${slug}` : null;
  const installed = parseVersion(version);
  let update = null;
  let latest = null;
  let failed = false;
  let expiresAt = 0;
  let pending;

  async function latestUpdate() {
    const response = await fetchRelease(`https://api.github.com/repos/${slug}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "Arcshift" },
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404) return null;
      throw new Error(`GitHub returned HTTP ${response.status}.`);
    }
    const { tag_name: tag, draft, prerelease, body } = await response.json();
    const parsed = parseVersion(tag);
    if (draft !== false || prerelease !== false || !parsed || parsed.prerelease) return null;
    const ref = encodeURIComponent(tag);
    return { version: tag.replace(/^v/i, ""), url: `${repositoryUrl}/releases/tag/${ref}`,
      archive: `https://codeload.github.com/${slug}/zip/refs/tags/${ref}`,
      notes: typeof body === "string" ? body.trim() : "", newer: isNewer(parsed, installed) };
  }

  async function refresh() {
    let interval = CHECK_INTERVAL;
    try {
      latest = await latestUpdate();
      update = latest?.newer ? { version: latest.version, url: latest.url } : null;
      failed = false;
    } catch {
      failed = true;
      interval = RETRY_INTERVAL;
    }
    expiresAt = now() + interval;
    return update;
  }

  async function check(force = false) {
    if (!slug || !installed || !fetchRelease || (!force && now() < expiresAt)) return update;
    pending ??= refresh().finally(() => { pending = undefined; });
    return pending;
  }

  return { check, repositoryUrl, get latest() { return latest; }, get failed() { return failed || !fetchRelease; } };
}
