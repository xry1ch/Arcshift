import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createApp } from "../server.mjs";
import { DEFAULTS } from "../workflow.mjs";
import { createImageLibraryFixture, createMockComfy } from "./mock-comfy.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const library = await createImageLibraryFixture();
const mock = createMockComfy(); mock.server.listen(0, "127.0.0.1"); await once(mock.server, "listening");
const app = createApp({ comfyUrl: `http://127.0.0.1:${mock.server.address().port}`, presetsFile: join(library.directory, "presets.json"), ...library.options }); app.listen(0, "127.0.0.1"); await once(app, "listening");
const origin = `http://127.0.0.1:${app.address().port}`;

async function holdRequest(page, url) {
  const { promise, resolve } = Promise.withResolvers();
  await page.route(url, async (route) => {
    await promise;
    await route.continue();
  }, { times: 1 });
  return resolve;
}

const visibleSkeletons = (page) => page.locator(".studio-grid > * > .workspace-skeleton:visible");
const skeletonPanels = (page) => visibleSkeletons(page).evaluateAll((elements) =>
  elements.map((element) => element.parentElement.id));
const allPanels = ["compose-workspace", "workflow-inspector", "preview-workspace", "queue-panel"];
const bootstrapRoute = (panel) => (url) => url.origin === origin && url.pathname === "/api/bootstrap" && url.searchParams.get("panel") === panel;

let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge" });
  for (const [panel, hash] of [
    ["generation", "image-generation"], ["edit", "image-edit"], ["i2i", "image-2-image"],
    ["video", "video-generation"], ["post", "post-processing"],
  ]) {
    const submit = async () => {
      const response = await fetch(origin + "/api/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...DEFAULTS, prompt: "Timing fixture" }) });
      assert.equal(response.status, 200); return response.json();
    };
    const running = await submit(), queued = await submit();
    const entries = [running, queued].map((entry) => ({ ...entry, panel, started: Date.now() - 3_600_000, state: { status: "queued" } }));
    const response = await fetch(origin + "/api/workspace/state", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values: { "workflow-studio.krea2.jobs": entries, "workflow-studio.krea2.selectedJob": queued.id } }),
    });
    assert.equal(response.status, 200, await response.text());
    const context = await browser.newContext({ viewport: { width: 1800, height: 1100 } });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${origin}/#${hash}`); await page.locator("#startup-cover").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#elapsed").isVisible(), false, "Queue time is not generation time.");
    await page.waitForFunction(() => document.title.startsWith("30% · "));
    await page.locator(`#queue-${running.id} .queue-select`).click();
    await page.locator("#elapsed").waitFor({ state: "visible" });
    assert.equal(await page.locator(".preview-heading h2").textContent(), "Preview");
    assert.match(await page.locator("#elapsed").textContent(), /^(?:0\.\d s|0:0\d)$/);

    const finish = mock.jobs.get(running.id).generationStarted + 65_432;
    mock.send({ type: "executing", data: { prompt_id: running.id, node: "47", timestamp: finish } });
    Object.assign(mock.jobs.get(running.id), { status: "approval", generationFinished: finish });
    await page.waitForFunction(() => document.querySelector("#preview-badge").textContent === "AWAITING APPROVAL" && document.querySelector("#elapsed").textContent === "1:05" && document.title.startsWith("READY · "));
    await page.waitForResponse((response) => response.url().endsWith(`/api/jobs/${running.id}`));
    assert.equal(await page.locator("#elapsed").textContent(), "1:05");
    const bootstrap = bootstrapRoute(panel);
    const booting = page.locator('.studio-grid[data-workspace-booting][aria-busy="true"][inert]');
    const releaseBootstrap = await holdRequest(page, bootstrap);
    const startupCover = page.locator("#startup-cover");
    let releasePreview;
    try {
      await Promise.all([page.waitForRequest((request) => bootstrap(new URL(request.url()))), page.reload({ waitUntil: "commit" })]);
      await booting.waitFor({ state: "attached" });
      await startupCover.waitFor();
      assert.deepEqual(await skeletonPanels(page), allPanels, `${panel} prepares all four skeletons during reload.`);
      assert.equal(await page.locator(".workspace").evaluate((element) => getComputedStyle(element).opacity), "0");
      if (panel === "edit") {
        const jobUrl = `${origin}/api/jobs/${running.id}`;
        releasePreview = await holdRequest(page, jobUrl);
        const pollingPreview = page.waitForRequest(jobUrl);
        releaseBootstrap();
        await pollingPreview;
        assert.equal(await startupCover.isVisible(), true, "The startup cover remains until the selected job is restored.");
      }
    } finally {
      releaseBootstrap();
      releasePreview?.();
    }
    await page.locator(".studio-grid:not([data-workspace-booting]):not([inert])").waitFor();
    await startupCover.waitFor({ state: "hidden" });
    assert.equal(await visibleSkeletons(page).count(), 0);
    assert.equal(await page.getByRole("navigation", { name: "Workflows" }).locator('[aria-current="page"]').getAttribute("href"), `#${hash}`);
    await page.locator("#preview-image").waitFor();
    assert.equal(await page.locator("#preview-badge").textContent(), "AWAITING APPROVAL");
    assert.equal(await page.locator(`#queue-${running.id} .queue-select`).getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator(`#queue-${queued.id}`).isVisible(), true);
    assert.equal(await page.locator("#elapsed").textContent(), "1:05", "Review timing survives reloads.");
    await page.locator(`#queue-${queued.id} .queue-select`).click();
    assert.equal(await page.locator("#elapsed").isVisible(), false);
    await page.locator(`#queue-${running.id} .queue-select`).click();
    assert.equal(await page.locator("#elapsed").textContent(), "1:05");
    for (const width of [390, 300]) {
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await page.locator(".preview-heading").evaluate((header) => {
        const bounds = header.getBoundingClientRect();
        return [...header.querySelectorAll("h2, #elapsed, .preview-actions")].every((element) => {
          const child = element.getBoundingClientRect(); return child.left >= bounds.left && child.right <= bounds.right;
        });
      }), true, `${panel} preview header fits at ${width}px.`);
    }
    await page.setViewportSize({ width: 1800, height: 1100 });
    await page.locator(`#queue-${queued.id} .queue-cancel`).click();
    await page.locator(`#queue-${queued.id}`).waitFor({ state: "detached" });
    await page.locator("#accept").click();
    await page.waitForFunction(() => document.querySelector("#preview-badge").textContent === "SAVED");
    assert.equal(await page.locator("#elapsed").textContent(), "1:05", "Saving does not restart the timer.");
    assert.equal(await page.title(), `${await page.locator("#workspace-title").textContent()} · Arcshift`);
    if (panel === "edit") {
      const releaseSwitch = await holdRequest(page, bootstrapRoute("generation"));
      try {
        await page.getByRole("link", { name: "Image Generation", exact: true }).click();
        await page.locator('.studio-grid[data-workspace-transition="loading"]').waitFor();
        assert.deepEqual(await skeletonPanels(page), ["compose-workspace", "workflow-inspector"]);
        assert.equal(await page.locator("#preview-image").isVisible(), true);
        assert.equal(await page.locator("#queue-panel .queue-summary").isVisible(), true);
      } finally { releaseSwitch(); }
      await page.locator(".studio-grid:not([data-workspace-transition])").waitFor();
      assert.equal(await visibleSkeletons(page).count(), 0);
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log("Timing browser checks passed in all five panels: live timing, queue exclusion, frozen review/save duration, job selection, startup cover on reload, tab skeleton transition and narrow headers.");
} finally {
  await browser?.close(); app.close(); app.closeAllConnections(); for (const socket of mock.sockets) socket.destroy(); mock.server.close(); mock.server.closeAllConnections();
  await library.cleanup();
}
