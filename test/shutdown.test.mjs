import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../server.mjs";
import { stopComfy } from "../shutdown.mjs";
import { InputError } from "../workflow.mjs";

test("shutdown requires same-origin JSON, preserves Studio on failure, then stops the configured service and listener", async () => {
  let calls = 0, fail = true;
  const app = createApp({ comfyUrl: "http://127.0.0.1:41999", stopComfyUI: async (url) => {
    calls++; assert.equal(url, "http://127.0.0.1:41999/");
    if (fail) throw new Error("Test: process could not be verified.");
    return { comfy: "stopped" };
  } });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const origin = `http://127.0.0.1:${app.address().port}`;
  const request = (headers = {}) => fetch(origin + "/api/shutdown", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}" });
  try {
    assert.equal((await fetch(origin + "/api/shutdown")).status, 404);
    assert.equal((await request({ Origin: "https://other.example" })).status, 403);
    assert.equal((await request({ "Content-Type": "text/plain" })).status, 415);
    assert.equal(calls, 0);
    assert.equal((await request()).status, 500);
    assert.equal((await fetch(origin + "/api/health")).status, 200);
    fail = false;
    const closed = once(app, "close");
    const result = await request();
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { ok: true, comfy: "stopped" });
    await closed;
    assert.equal(calls, 2);
    await assert.rejects(fetch(origin + "/api/health"));
  } finally { if (app.listening) { app.close(); app.closeAllConnections(); } }
});

test("restart prepares the launcher for the original endpoints before stopping and reports the old instance", async () => {
  const comfyUrl = "http://127.0.0.1:41999/", events = [];
  let failure = "prepare", port;
  const app = createApp({ comfyUrl,
    prepareServiceRestart: async (url, studioPort) => {
      assert.equal(url, comfyUrl); assert.equal(studioPort, port);
      events.push("prepare");
      if (failure === "prepare") throw new Error("Spawn failed");
      return () => events.push("cancel");
    },
    stopComfyUI: async (url) => {
      assert.equal(url, comfyUrl);
      events.push("stop");
      if (failure === "stop") throw new InputError("ComfyUI could not be verified.", 502);
      return { comfy: "stopped" };
    },
  });
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  port = app.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const health = () => fetch(origin + "/api/health", { headers: { Connection: "close" } }).then((response) => response.json());
  const request = (headers = {}, body = "{}") => fetch(origin + "/api/restart", { method: "POST", headers: { Connection: "close", "Content-Type": "application/json", ...headers }, body });
  let replacement;
  try {
    const { instanceId } = await health();
    assert.match(instanceId, /^[0-9a-f-]{36}$/);
    assert.equal((await request({ Origin: "https://other.example" })).status, 403);
    assert.equal((await request({}, "invalid")).status, 400);
    assert.deepEqual(events, []);
    const unavailable = await request();
    assert.equal(unavailable.status, 502);
    assert.match((await unavailable.json()).error, /Could not prepare the restart/);
    assert.deepEqual(events.splice(0), ["prepare"]);
    assert.equal((await health()).instanceId, instanceId);
    failure = "stop";
    const refused = await request();
    assert.equal(refused.status, 502);
    assert.match((await refused.json()).error, /could not be verified/);
    assert.deepEqual(events.splice(0), ["prepare", "stop", "cancel"]);
    assert.equal((await health()).instanceId, instanceId);
    failure = null;
    const closed = once(app, "close");
    const result = await request();
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { ok: true, comfy: "stopped", instanceId });
    await closed;
    assert.deepEqual(events, ["prepare", "stop"]);
    replacement = createApp({ comfyUrl });
    replacement.listen(port, "127.0.0.1"); await once(replacement, "listening");
    assert.notEqual((await health()).instanceId, instanceId);
  } finally {
    for (const server of [app, replacement]) if (server?.listening) {
      const closed = once(server, "close"); server.close(); server.closeAllConnections(); await closed;
    }
  }
});

test("Windows shutdown refuses an unrelated service on the configured port", { skip: process.platform !== "win32" }, async () => {
  const app = createApp();
  app.listen(0, "127.0.0.1"); await once(app, "listening");
  const origin = `http://127.0.0.1:${app.address().port}`;
  try {
    await assert.rejects(stopComfy(origin), /could not be verified as ComfyUI/);
    assert.equal((await fetch(origin + "/api/health")).status, 200);
  } finally {
    const closed = once(app, "close"); app.close(); app.closeAllConnections(); await closed;
  }
});
