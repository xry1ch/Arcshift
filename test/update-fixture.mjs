import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { APP_VERSION } from "../server-version.mjs";
import { createImageLibraryFixture, createMockComfy } from "./mock-comfy.mjs";
import { once } from "node:events";

export async function updateFixture() {
  const fixture = await createImageLibraryFixture();
  const root = join(fixture.directory, "Arcshift");
  const version = (Number(APP_VERSION.split(".")[0]) + 1) + ".0.0";
  const mock = createMockComfy();
  await mkdir(root);
  for (const name of await readdir(new URL("../", import.meta.url))) {
    if (name.endsWith(".mjs") || ["package.json", "public", "workflows", "install-update.py"].includes(name)) {
      await cp(new URL("../" + name, import.meta.url), join(root, name), { recursive: true });
    }
  }
  const setupProgressFile = join(root, "User", "onboarding.json");
  await mkdir(join(root, "User"));
  await writeFile(setupProgressFile, JSON.stringify({
    stage: "complete", theme: "midnight", steps: { models: { files: [] }, edit: { files: [] }, video: { files: [] } },
    loraFolders: { global: true, folders: {} }, storage: { tabs: {}, galleryFolder: "" },
  }));
  const { createApp } = await import(pathToFileURL(join(root, "server.mjs")));
  await once(mock.server.listen(0, "127.0.0.1"), "listening");
  const requests = [];
  let extra = "";
  const options = {
    comfyUrl: "http://127.0.0.1:" + mock.server.address().port, setupProgressFile,
    prepareServiceRestart: async () => {}, stopComfyUI: async () => ({ comfy: "stopped" }),
    resolveStoragePaths: async () => ({ python: "python", input: root, output: root, models: root }),
    setup: { installation: async () => fixture.directory }, ...fixture.options,
    releaseFetch: async (url) => {
      requests.push(url);
      if (url.endsWith("/releases/latest")) return Response.json({
        tag_name: "v" + version, draft: false, prerelease: false,
        body: "## What's Changed\n* Save workspace drafts automatically\n* Improved video previews by @artist in https://github.com/xry1ch/Arcshift/pull/42\n### Fixes\n- Keep the selected workspace after restarting Arcshift",
      });
      return new Response(execFileSync("python", ["-c", `
import io, json, sys, zipfile, pathlib
data = io.BytesIO()
with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as archive:
    for path in pathlib.Path(".").rglob("*"):
        if not path.is_file() or path.parts[0] in ("User", "dummy"):
            continue
        content = path.read_bytes()
        if path.name == "package.json":
            content = json.dumps({**json.loads(content), "version": sys.argv[1]})
        if path.name == "app.js":
            content += b"\\n// updated"
        archive.writestr("Arcshift-test/" + path.as_posix(), content)
    archive.writestr("Arcshift-test/User/onboarding.json", "do not install")
    if sys.argv[2]:
        archive.writestr("Arcshift-test/" + sys.argv[2], "invalid")
sys.stdout.buffer.write(data.getvalue())
`, version, extra], { cwd: root, maxBuffer: 8 * 1024 * 1024 }));
    },
  };
  let server = createApp(options);
  await once(server.listen(0, "127.0.0.1"), "listening");
  return { root, version, requests, mock, origin: "http://127.0.0.1:" + server.address().port,
    addFile(name) { extra = name; },
    async restart() {
      const { port } = server.address();
      await once(server, "close");
      // Import from a fresh path so the replacement loads its own modules and version.
      const next = join(fixture.directory, "replacement");
      await cp(root, next, { recursive: true });
      const replacement = await import(pathToFileURL(join(next, "server.mjs")));
      server = replacement.createApp(options);
      await once(server.listen(port, "127.0.0.1"), "listening");
    },
    async cleanup() {
      for (const socket of mock.sockets) socket.destroy();
      for (const listener of [server, mock.server]) { listener.close(); listener.closeAllConnections(); }
      await fixture.cleanup();
    },
  };
}
