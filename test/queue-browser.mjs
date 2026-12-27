import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createApp } from "../server.mjs";
import { DEFAULTS } from "../workflow.mjs";
import { createImageLibraryFixture, createMockComfy } from "./mock-comfy.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const fixture = await createImageLibraryFixture();
const mock = createMockComfy();
await once(mock.server.listen(0, "127.0.0.1"), "listening");
const app = createApp({
  comfyUrl: `http://127.0.0.1:${mock.server.address().port}`,
  presetsFile: join(fixture.directory, "presets.json"),
  ...fixture.options,
});
await once(app.listen(0, "127.0.0.1"), "listening");
const origin = `http://127.0.0.1:${app.address().port}`;

let browser;
try {
  const ids = [];
  for (const prompt of ["First job", "Second job", "Third job"]) {
    const response = await fetch(origin + "/api/generate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...DEFAULTS, panel: "generation", prompt }),
    });
    assert.equal(response.status, 200);
    ids.push((await response.json()).id);
  }
  const [first, second, third] = ids;
  const failure = "LM Studio returned no final message.";
  browser = await chromium.launch({ headless: true, channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge" });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/#character");
  await page.locator("#startup-cover").waitFor({ state: "hidden" });
  const row = (id) => page.locator(`#queue-${id}`);
  const status = (id, value) => row(id).locator(`.queue-status[data-state="${value}"]`);
  await status(first, "running").waitFor();
  assert.equal(await page.locator("#queue-count").textContent(), "3");

  Object.assign(mock.jobs.get(first), { status: "failed", error: failure });
  mock.startNext();
  await status(first, "failed").waitFor();
  await row(second).locator('.queue-select[aria-pressed="true"]').waitFor();
  assert.equal(await page.locator("#queue-count").textContent(), "2");
  assert.equal(await page.locator("#queue-summary-state").textContent(), "1 running · 1 needs attention");

  await row(first).locator(".queue-select").click();
  await page.locator("#job-status").getByText(failure, { exact: true }).waitFor();
  mock.jobs.delete(third);
  await status(third, "missing").waitFor();
  assert.equal(await page.locator("#job-status").textContent(), failure);
  assert.equal(await page.locator("#queue-count").textContent(), "1");
  const key = "workflow-studio.krea2.jobs";
  await page.waitForFunction(async ({ key, first, failure }) => {
    const state = await (await fetch("/api/workspace/state")).json();
    return state[key]?.find(({ id }) => id === first)?.state.error === failure;
  }, { key, first, failure });
  await page.reload();
  await page.locator("#startup-cover").waitFor({ state: "hidden" });
  assert.equal(await page.locator("#job-status").textContent(), failure);
  await row(third).getByRole("button", { name: /Dismiss job/ }).click();
  await row(third).waitFor({ state: "detached" });
  await row(first).getByRole("button", { name: /Dismiss job/ }).click();
  await row(second).locator('.queue-select[aria-pressed="true"]').waitFor();
  await row(second).getByRole("button", { name: /Cancel job/ }).click();
  await row(second).waitFor({ state: "detached" });
  await page.locator('a[href="#image-generation"]').click();
  await page.getByRole("heading", { name: "Image Generation", exact: true }).waitFor();
  await page.locator("#generate:enabled").waitFor();
  await page.locator("#prompt:enabled").fill("A small village in the snow");
  const submitted = page.waitForResponse(response => response.url().endsWith("/api/generate"));
  await page.keyboard.down("Control");
  await page.keyboard.down("Enter");
  const result = await (await submitted).json();
  await page.locator("#generate:enabled").waitFor();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await page.keyboard.up("Control");
  await page.locator("#prompt").fill("Another draft");
  await row(result.id).getByRole("button", { name: /Reuse settings/ }).click();
  await row(result.id).locator('[data-state="applied"]').waitFor();
  assert.equal(await page.inputValue("#prompt"), "A small village in the snow");
  assert.equal(await page.locator("#queue-count").textContent(), "1");
  assert.deepEqual(errors, []);
  console.log("Queue browser checks passed: failed and unavailable rows, continued generation, details after reload, dismissal and cancellation.");
} finally {
  await browser?.close();
  app.close(); app.closeAllConnections();
  for (const socket of mock.sockets) socket.destroy();
  mock.server.close(); mock.server.closeAllConnections();
  await fixture.cleanup();
}
