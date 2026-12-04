import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../server.mjs";

for (const headersSent of [false, true]) test(`abandoning media cancels ComfyUI's transfer ${headersSent ? "after" : "before"} its headers arrive`, async () => {
  let started, closed, timer;
  const began = new Promise((resolve) => { started = resolve; }), ended = new Promise((resolve) => { closed = resolve; });
  const upstream = createServer((request, response) => {
    response.on("close", () => { clearInterval(timer); closed(); });
    started();
    if (headersSent) {
      response.writeHead(206, { "Content-Type": "video/mp4", "Content-Length": 64 * 1024 * 1024, "Content-Range": `bytes 0-${64 * 1024 * 1024 - 1}/${64 * 1024 * 1024}`, "Accept-Ranges": "bytes" });
      response.write(Buffer.alloc(65536)); timer = setInterval(() => response.write(Buffer.alloc(65536)), 50);
    }
  });
  upstream.listen(0, "127.0.0.1"); await once(upstream, "listening");
  const app = createApp({ comfyUrl: `http://127.0.0.1:${upstream.address().port}` }); app.listen(0, "127.0.0.1"); await once(app, "listening");
  const controller = new AbortController();
  try {
    const pending = fetch(`http://127.0.0.1:${app.address().port}/api/image?filename=slow.mp4&type=temp`, { headers: { Range: "bytes=0-" }, signal: controller.signal }).catch(() => null);
    await began;
    if (headersSent) { const response = await pending; assert.equal(response.status, 206); await response.body.getReader().read(); }
    controller.abort(); await pending;
    assert.equal(await Promise.race([ended.then(() => true), delay(500).then(() => false)]), true, "The abandoned upstream download must close promptly.");
    const health = await fetch(`http://127.0.0.1:${app.address().port}/api/health`); assert.equal(health.status, 200);
  } finally { clearInterval(timer); app.close(); app.closeAllConnections(); upstream.close(); upstream.closeAllConnections(); }
});
