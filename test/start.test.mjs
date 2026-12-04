import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { startServices, comfyCommand, isStudioProcess } from "../start.mjs";
import { STUDIO_MODEL_PATHS } from "../refmod-library.mjs";
import { waitForProcessExit } from "../shutdown.mjs";
import { APP_ID, APP_NAME, APP_VERSION } from "../server-version.mjs";

const execute = promisify(execFile);
const launchMessage = APP_NAME + " " + APP_VERSION + " is ready at";
test("the ComfyUI command keeps the portable launch options and disables its browser", () => {
  const root = resolve(tmpdir(), "ComfyUI portable");
  const original = 'echo Ignore ComfyUI/main.py\n"%~dp0python_embeded/python.exe" -s "ComfyUI/main.py" --windows-standalone-build --fast-disk\necho Finished\npause';
  const result = comfyCommand(original, root);
  assert.equal(result.command, join(root, "python_embeded", "python.exe"));
  assert.deepEqual(result.args, ["-s", "ComfyUI/main.py", "--windows-standalone-build", "--fast-disk", "--disable-auto-launch", "--extra-model-paths-config", STUDIO_MODEL_PATHS]);
  assert.equal(result.args.some((arg) => arg.includes("input-directory") || arg.includes("output-directory")), false);
  const slash = String.fromCharCode(92);
  const windows = comfyCommand(`.${slash}python_embeded${slash}python.exe -s ComfyUI${slash}main.py --fast-disk --extra-model-paths-config existing.yaml`, root);
  assert.equal(windows.command, join(root, "python_embeded", "python.exe"));
  assert.deepEqual(windows.args, ["-s", `ComfyUI${slash}main.py`, "--fast-disk", "--extra-model-paths-config", "existing.yaml", "--disable-auto-launch", "--extra-model-paths-config", STUDIO_MODEL_PATHS]);
  assert.throws(() => comfyCommand('echo ComfyUI/main.py\npause', root), /Could not find/);
});
async function unusedPort() {
  const server = createServer(); server.listen(0, "127.0.0.1"); await once(server, "listening");
  const port = server.address().port; const closed = once(server, "close"); server.close(); await closed; return port;
}

test("Arcshift upgrades the old server identity and preserves the running ComfyUI service", async () => {
  for (const version of [undefined, "previous-version"]) {
    const comfy = createServer((_request, response) => response.end('{"system":{"comfyui_version":"test"}}'));
    comfy.listen(0, "127.0.0.1"); await once(comfy, "listening");
    let studio = createServer((_request, response) => response.end(JSON.stringify({ app: "workflow-studio", version })));
    studio.listen(0, "127.0.0.1"); await once(studio, "listening");
    const port = studio.address().port;
    let restarted = 0, launched = 0;
    const options = { comfyUrl: `http://127.0.0.1:${comfy.address().port}`, studioUrl: `http://127.0.0.1:${port}`, studioVersion: "current-version",
      startComfy: () => { throw new Error("ComfyUI must be preserved"); },
      restartStudio: async () => { restarted++; const closed = once(studio, "close"); studio.close(); studio.closeAllConnections(); await closed; },
      startStudio: async () => { launched++; studio = createServer((_request, response) => response.end(JSON.stringify({ app: APP_ID, version: "current-version" }))); studio.listen(port, "127.0.0.1"); await once(studio, "listening"); },
    };
    try {
      await assert.rejects(startServices({ ...options, restartStudio: undefined }), /older server/);
      assert.equal(launched, 0);
      await startServices(options);
      assert.equal(restarted, 1); assert.equal(launched, 1);
      await startServices(options);
      assert.equal(restarted, 1); assert.equal(launched, 1);
    } finally {
      const closed = once(studio, "close"); studio.close(); studio.closeAllConnections(); await closed;
      const comfyClosed = once(comfy, "close"); comfy.close(); comfy.closeAllConnections(); await comfyClosed;
    }
  }
});

test("Studio restart verifies the exact Node entry point before stopping a process", () => {
  const path = "C:/Studio [test]/server.mjs";
  assert.equal(isStudioProcess({ Name: "node.exe", CommandLine: '"C:\\Program Files\\nodejs\\node.exe" "C:\\Studio [test]\\server.mjs"' }, path), true);
  for (const info of [
    { Name: "python.exe", CommandLine: `python.exe "${path}"` },
    { Name: "node.exe", CommandLine: `node.exe "${path}.bak"` },
    { Name: "node.exe", CommandLine: `node.exe other.mjs --path "${path}"` },
    { Name: "node.exe", CommandLine: "node.exe server.mjs" }, null,
    { Name: "node.exe", CommandLine: `node.exe ${path}` },
  ]) assert.equal(isStudioProcess(info, path), false);
});

test("startup retries a reset connection without launching duplicate services", async () => {
  let attempts = 0;
  const comfy = createServer((request, response) => { attempts++; if (attempts === 1) request.socket.destroy(); else response.end('{"system":{"comfyui_version":"test"}}'); });
  const studio = createServer((_request, response) => response.end(JSON.stringify({ app: APP_ID })));
  comfy.listen(0, "127.0.0.1"); studio.listen(0, "127.0.0.1"); await Promise.all([once(comfy, "listening"), once(studio, "listening")]);
  try {
    await startServices({ comfyUrl: `http://127.0.0.1:${comfy.address().port}`, studioUrl: `http://127.0.0.1:${studio.address().port}`,
      startComfy: () => { throw new Error("Do not duplicate ComfyUI"); }, startStudio: () => { throw new Error("Do not duplicate Studio"); } });
    assert.equal(attempts, 2);
  } finally {
    const closed = [once(comfy, "close"), once(studio, "close")]; comfy.close(); comfy.closeAllConnections(); studio.close(); studio.closeAllConnections(); await Promise.all(closed);
  }
});
test("startup refuses unrelated services and non-local addresses", async () => {
  let launches = 0;
  const server = createServer((request, response) => response.end('{"app":"other-service"}'));
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const options = { comfyUrl: `http://127.0.0.1:${server.address().port}`, studioUrl: "http://127.0.0.1:3001", startComfy: () => launches++, startStudio: () => launches++ };
  try {
    await assert.rejects(startServices(options), /did not identify itself as ComfyUI/);
    await assert.rejects(startServices({ ...options, comfyUrl: "http://external.example" }), /local HTTP/);
    assert.equal(launches, 0);
  } finally { const closed = once(server, "close"); server.close(); server.closeAllConnections(); await closed; }
});
test("startup reports an early exit or timeout before starting Studio", async () => {
  const comfyUrl = `http://127.0.0.1:${await unusedPort()}`;
  const options = { comfyUrl, studioUrl: "http://127.0.0.1:3001", startComfy: () => ({ exitCode: 1 }), startStudio: () => { throw new Error("Studio must not start"); }, timeoutMs: 25, intervalMs: 1 };
  await assert.rejects(startServices(options), /exited before it was ready/);
  await assert.rejects(startServices({ ...options, startComfy: () => null }), /did not become ready/);
});
test("Windows launcher opens standalone Arcshift, serializes concurrent starts and reuses running services", { skip: process.platform !== "win32" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "studio launcher & test "));
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + "\\studio launcher & test "));
  const app = join(root, "Apps", "Arcshift"), records = join(root, "started.jsonl");
  const comfyPort = await unusedPort(), studioPort = await unusedPort();
  await mkdir(join(app, "workflows"), { recursive: true });
  for (const file of ["start.mjs", "shutdown.mjs", "server-version.mjs", "refmod-library.mjs", "workflow.mjs", "package.json", "arcshift-model-paths.yaml", "workflows/KREA 2.json"]) {
    await copyFile(new URL(`../${file}`, import.meta.url), join(app, file));
  }
  const fixture = (name, port, result, wait) => `const {createServer}=require('node:http'), {appendFileSync}=require('node:fs');
    appendFileSync(${JSON.stringify(records)},JSON.stringify({name:${JSON.stringify(name)},pid:process.pid,args:process.argv.slice(2)})+'\\n');
    setTimeout(()=>createServer((req,res)=>res.end(${name === "studio" ? "JSON.stringify({app:APP_ID,version:SERVER_VERSION})" : JSON.stringify(JSON.stringify(result))})).listen(${port},'127.0.0.1'),${wait});`;
  await mkdir(join(root, "ComfyUI"));
  await writeFile(join(root, "ComfyUI", "main.py"), fixture("comfy", comfyPort, { system: { comfyui_version: "test" } }, 450));
  await writeFile(join(app, "server.mjs"), "import {APP_ID, SERVER_VERSION} from './server-version.mjs'; import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);\n" + fixture("studio", studioPort, { app: APP_ID }, 100));
  await writeFile(join(app, ".studio-start.lock"), String(process.pid));
  const env = { ...process.env, PORT: String(studioPort), COMFYUI_URL: `http://127.0.0.1:${comfyPort}` };
  const run = () => execute(process.execPath, [join(app, "start.mjs")], { cwd: app, env, windowsHide: true, timeout: 15_000 });
  const runBurst = async () => {
    const launches = await Promise.allSettled(Array.from({ length: 8 }, run));
    const output = launches.map((launch) => {
      if (launch.status === "rejected") throw launch.reason;
      return launch.value.stdout;
    });
    assert.ok(output.every((value) => value.includes("Startup is already in progress") || value.includes(launchMessage)));
    assert.ok(output.some((value) => /Startup is already in progress/.test(value)));
    assert.ok(output.some((value) => value.includes(launchMessage)));
  };
  const entries = async () => (await readFile(records, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
  let started = [];
  try {
    await runBurst();
    started = await entries(); assert.deepEqual(started.map((item) => item.name), ["studio"]);
    assert.equal((await (await fetch(`http://127.0.0.1:${studioPort}/api/health`)).json()).app, APP_ID);
    const originalStudioPid = started[0].pid;

    await writeFile(join(root, "run_nvidia_gpu.bat"), '@echo off\r\npause\r\n');
    const failedPortable = await run();
    assert.ok(failedPortable.stdout.includes(launchMessage));
    assert.match(failedPortable.stderr, /Could not find the ComfyUI\/main\.py command/);
    assert.deepEqual(await entries(), started);

    await writeFile(join(root, "run_nvidia_gpu.bat"), '@echo off\r\nnode "ComfyUI/main.py"\r\npause\r\n');
    await runBurst();
    started = await entries(); assert.deepEqual(started.map((item) => item.name), ["studio", "comfy"]);
    assert.equal(started[0].pid, originalStudioPid);
    assert.deepEqual(started[1].args, ["--disable-auto-launch", "--extra-model-paths-config", join(app, "arcshift-model-paths.yaml")]);
    assert.equal((await (await fetch(env.COMFYUI_URL + "/system_stats")).json()).system.comfyui_version, "test");
    assert.equal((await (await fetch(`http://127.0.0.1:${studioPort}/api/health`)).json()).app, APP_ID);
    await run(); assert.equal((await entries()).length, 2);
    const originalComfyPid = started[1].pid;
    const serverFile = join(app, "server.mjs"); await writeFile(serverFile, await readFile(serverFile, "utf8") + "\n// Updated backend\n");
    await runBurst(); started = await entries();
    assert.deepEqual(started.map((item) => item.name), ["studio", "comfy", "studio"]);
    assert.notEqual(started[2].pid, originalStudioPid);
    assert.doesNotThrow(() => process.kill(originalComfyPid, 0));

    const studioPid = started[2].pid;
    const restart = execute(process.execPath, [join(app, "start.mjs"), "--wait-for-studio-exit", String(studioPid)], { cwd: app, env, windowsHide: true, timeout: 15_000 });
    try {
      assert.equal(await Promise.race([restart.then(() => "finished"), delay(300, "waiting")]), "waiting");
      process.kill(originalComfyPid);
      process.kill(studioPid);
      await restart;
      started = await entries();
      const restarted = started.slice(3);
      assert.deepEqual(restarted.map((item) => item.name).sort(), ["comfy", "studio"]);
      const comfy = restarted.find((item) => item.name === "comfy");
      assert.deepEqual(comfy.args.slice(-2), ["--port", String(comfyPort)]);
      assert.notEqual(comfy.pid, originalComfyPid);
      assert.notEqual(restarted.find((item) => item.name === "studio").pid, studioPid);
    } finally { await restart.catch(() => {}); }
  } finally {
    started = await entries();
    for (const item of started) { try { process.kill(item.pid); } catch {} }
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});

test("Windows GUI and batch entry points dispatch the hidden Arcshift launcher", { skip: process.platform !== "win32" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "studio GUI launcher & test "));
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + "\\studio GUI launcher & test "));
  const records = join(root, "launches.jsonl");
  try {
    for (const file of ["Start Arcshift.bat", "Start Arcshift.vbs"]) {
      await copyFile(new URL("../" + file, import.meta.url), join(root, file));
    }
    await writeFile(join(root, "start.mjs"), `import {appendFileSync} from 'node:fs'; appendFileSync(${JSON.stringify(records)},JSON.stringify({args:process.argv.slice(2),cwd:process.cwd()})+'\\n');`);
    const count = async (expected) => {
      for (let attempt = 0; attempt < 60; attempt++) {
        const entries = (await readFile(records, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
        if (entries.length === expected) return entries;
        await delay(50);
      }
      throw new Error("GUI launcher did not dispatch Node.");
    };
    await execute("wscript.exe", ["//nologo", join(root, "Start Arcshift.vbs")], { windowsHide: true, timeout: 5000 });
    await count(1);
    await execute("cmd.exe", ["/d", "/s", "/c", `""${join(root, "Start Arcshift.bat")}""`], { windowsHide: true, windowsVerbatimArguments: true, timeout: 5000 });
    const entries = await count(2);
    assert.ok(entries.every((item) => item.cwd === root));
    assert.ok(entries.every((item) => JSON.stringify(item.args) === JSON.stringify(["--open", "--gui"])));
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); }
});

test("Windows finds, saves and relaunches a chosen Portable installation outside the Arcshift folder", { skip: process.platform !== "win32" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "studio onboarding test "));
  assert.ok(resolve(root).startsWith(resolve(tmpdir()) + "\\studio onboarding test "));
  const home = join(root, "profile"), app = join(root, "arcshift");
  const installation = join(home, "Downloads", "ComfyUI_windows_portable");
  const records = join(root, "started.jsonl"), choice = join(app, "User", "comfy-installation.json");
  const comfyStarted = join(root, "comfy-started"), allowComfyReady = join(root, "allow-comfy-ready");
  const comfyPort = await unusedPort(), studioPort = await unusedPort();
  const comfyUrl = `http://127.0.0.1:${comfyPort}`;
  const env = { ...process.env, USERPROFILE: home, PORT: String(studioPort), COMFYUI_URL: comfyUrl };
  const options = { cwd: app, env, windowsHide: true, timeout: 15_000 };
  const entries = async () => (await readFile(records, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map(JSON.parse);
  const entryPoint = join(app, "start.mjs");
  const run = (script) => execute(process.execPath, ["--input-type=module", "--eval", script], options);
  const portableImport = `import { configureComfyInstallation, configuredComfyInstallation, findComfyInstallations, portableComfyPaths } from ${JSON.stringify(pathToFileURL(entryPoint).href)};`;
  const launcher = join(installation, "run_nvidia_gpu.bat");
  try {
    await mkdir(join(app, "workflows"), { recursive: true });
    await mkdir(join(installation, "python_embeded"), { recursive: true });
    await mkdir(join(installation, "ComfyUI"), { recursive: true });
    for (const file of ["start.mjs", "shutdown.mjs", "server-version.mjs", "refmod-library.mjs", "workflow.mjs", "package.json", "arcshift-model-paths.yaml", "workflows/KREA 2.json"]) {
      await copyFile(new URL(`../${file}`, import.meta.url), join(app, file));
    }
    await copyFile(process.execPath, join(installation, "python_embeded", "python.exe"));
    await writeFile(join(installation, "ComfyUI", "main.py"), `
      const { createServer } = require("node:http");
      const { appendFileSync, existsSync, writeFileSync } = require("node:fs");
      appendFileSync(${JSON.stringify(records)}, JSON.stringify({ service: "comfy", pid: process.pid, args: process.argv.slice(2) }) + "\\n");
      const port = Number(process.argv[process.argv.lastIndexOf("--port") + 1]);
      const listen = () => createServer((_request, response) => response.end('{"system":{"comfyui_version":"test"}}')).listen(port, "127.0.0.1");
      if (process.env.FRAMEFIELD_TEST_CONCURRENT_START) {
        writeFileSync(${JSON.stringify(comfyStarted)}, "");
        const timer = setInterval(() => {
          if (!existsSync(${JSON.stringify(allowComfyReady)})) return;
          clearInterval(timer);
          listen();
        }, 20);
      } else listen();
    `);
    await writeFile(join(app, "server.mjs"), `
      import { createServer } from "node:http";
      import { appendFileSync, existsSync } from "node:fs";
      import { setTimeout as delay } from "node:timers/promises";
      import { APP_ID, SERVER_VERSION } from "./server-version.mjs";
      appendFileSync(${JSON.stringify(records)}, JSON.stringify({ service: "studio", pid: process.pid }) + "\\n");
      if (process.env.FRAMEFIELD_TEST_CONCURRENT_START) {
        while (!existsSync(${JSON.stringify(comfyStarted)})) await delay(20);
      }
      createServer((_request, response) => response.end(JSON.stringify({ app: APP_ID, version: SERVER_VERSION }))).listen(${studioPort}, "127.0.0.1");
    `);
    await writeFile(launcher, 'python_embeded/python.exe -c "raise SystemExit" ComfyUI/main.py\n');
    await assert.rejects(run(`${portableImport} await configureComfyInstallation(${JSON.stringify(installation)}, ${JSON.stringify(comfyUrl)});`),
      /Choose the ComfyUI Portable folder/);
    await assert.rejects(readFile(choice), { code: "ENOENT" });

    await writeFile(launcher, 'python_embeded/python.exe ComfyUI/main.py --base-directory custom-data --input-directory my-input --output-directory my-output\n');
    const configured = await run(`${portableImport}
      const candidates = await findComfyInstallations();
      const selected = await configureComfyInstallation(candidates[0], ${JSON.stringify(comfyUrl)});
      console.log(JSON.stringify({ candidates, selected, stored: await configuredComfyInstallation(), paths: await portableComfyPaths() }));
    `);
    const expected = { directory: installation };
    assert.deepEqual(JSON.parse(configured.stdout), {
      candidates: [installation], selected: installation, stored: installation,
      paths: { ...expected, python: join(installation, "python_embeded", "python.exe"), input: join(installation, "my-input"),
        output: join(installation, "my-output"), models: join(installation, "custom-data", "models"), customNodesDirectory: join(installation, "custom-data", "custom_nodes") },
    });
    assert.deepEqual(JSON.parse(await readFile(choice, "utf8")), expected);
    const [first] = await entries();
    assert.equal(first.service, "comfy");
    process.kill(first.pid);
    await waitForProcessExit(first.pid, 3000, "Fixture ComfyUI did not stop.");

    const startup = execute(process.execPath, [entryPoint], { ...options, env: { ...env, FRAMEFIELD_TEST_CONCURRENT_START: "1" } });
    void startup.catch(() => {});
    try {
      const healthUrl = `http://127.0.0.1:${studioPort}/api/health`;
      const deadline = Date.now() + 5000;
      let health;
      while (!health && Date.now() < deadline) {
        health = await fetch(healthUrl).then((response) => response.json()).catch(() => null);
        if (!health) await delay(30);
      }
      assert.equal(health?.app, APP_ID, "Arcshift must be ready while ComfyUI is still starting");
      await assert.rejects(fetch(comfyUrl));
      const duplicate = await execute(process.execPath, [entryPoint], options);
      assert.match(duplicate.stdout, /Startup is already in progress/);
    } finally {
      await writeFile(allowComfyReady, "");
      await startup;
    }
    const launched = await entries();
    assert.deepEqual(launched.slice(1).map(({ service }) => service).sort(), ["comfy", "studio"]);
    assert.deepEqual(launched.slice(1).find(({ service }) => service === "comfy").args, first.args);
    assert.deepEqual(first.args.slice(-4), ["--port", String(comfyPort), "--listen", "127.0.0.1"]);
  } finally {
    for (const { pid } of await entries()) { try { process.kill(pid); } catch {} }
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});
