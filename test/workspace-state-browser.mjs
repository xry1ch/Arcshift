import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createApp } from "../server.mjs";
import { CATALOG, createImageLibraryFixture, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const fixture = await createImageLibraryFixture();
const mock = createMockComfy();
const settingsKey = "workflow-studio.krea2.settings";
const soundKey = "workflow-studio.krea2.soundEnabled";
const compareKey = "workflow-studio.krea2.compareEdits";
const errorMessages = [];
const generationPrompt = "A winter train at sunrise";
const editPrompt = "Make the snow cooler";
const loRA = CATALOG.loras[0];

async function listen(server, port = 0) {
  await once(server.listen(port, "127.0.0.1"), "listening");
  return server.address().port;
}
async function closeServer(server) {
  if (!server?.listening) return;
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
}
async function newPage(browser) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.on("pageerror", (error) => errorMessages.push(error.message));
  return page;
}
async function go(page, url, path) {
  const panel = path === "image-edit" ? "edit" : "generation";
  const bootstrap = page.waitForResponse((response) => {
    const endpoint = new URL(response.url());
    return endpoint.pathname === "/api/bootstrap" && endpoint.searchParams.get("panel") === panel && response.ok();
  });
  await page.goto(url + "/#" + path);
  await bootstrap;
  await page.locator("#startup-cover").waitFor({ state: "hidden" });
  await page.locator(".studio-grid:not([data-workspace-booting], [data-workspace-transition])").waitFor();
  await page.getByText("ComfyUI connected", { exact: true }).waitFor();
}
async function seeLoraPanel(page) {
  await page.locator("#inspector-tab-loras").click();
  await page.locator("#lora-list").waitFor();
}
const image = (page) => page.locator('#source-pick[aria-busy="false"] #source-thumbnail');
const prompt = (page) => page.locator("#prompt");
let app, browser;
try {
  const comfyUrl = "http://127.0.0.1:" + await listen(mock.server);
  const setupProgressFile = join(fixture.directory, "onboarding.json");
  await writeFile(setupProgressFile, JSON.stringify({
    stage: "complete", theme: "midnight",
    steps: { models: { files: [], preferences: {} }, edit: { files: [], preferences: {} }, video: { files: [], preferences: {} } },
    loraFolders: { global: true, folders: {} },
    storage: { tabs: {}, galleryFolder: "" },
  }));
  function makeApp() {
    return createApp({
      comfyUrl, setupProgressFile,
      setup: { installation: async () => fixture.directory },
      resolveStoragePaths: async () => ({ input: fixture.directory, output: fixture.directory, models: fixture.directory }),
      presetsFile: join(fixture.directory, "presets.json"),
      characterProfilesFile: join(fixture.directory, "characters.json"),
      characterSwapDirectory: join(fixture.directory, "character-swap"),
      refmodUserDirectory: join(fixture.directory, "refmods"),
      ...fixture.options,
    });
  }
  app = makeApp();
  const port = await listen(app);
  const url = "http://127.0.0.1:" + port;
  browser = await chromium.launch({ channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge", headless: true });
  const first = await newPage(browser);
  await first.addInitScript(({ settingsKey, soundKey, loRA }) => {
    const loras = [{ name: loRA, enabled: true, strength: 0.6, strengthClip: null }];
    localStorage.setItem(settingsKey, JSON.stringify({ prompt: "Stale browser prompt", loras }));
    localStorage.setItem(soundKey, "true");
    localStorage.setItem("workflow-studio.krea2.loraPresets", JSON.stringify([{ name: "Stale browser preset", loras }]));
  }, { settingsKey, soundKey, loRA });
  await go(first, url, "image-generation");
  await seeLoraPanel(first);
  assert.equal(await first.locator("#lora-list .lora-row").count(), 0);
  assert.deepEqual(await first.locator("#lora-preset option").allTextContents(), ["Custom"]);
  assert.equal(await prompt(first).inputValue(), "");
  assert.equal(await first.locator("#completion-sound").isChecked(), false);

  const delayedPrompt = "An earlier prompt";
  let releaseEarlierWrite, confirmEarlierWrite;
  const earlierWrite = new Promise((resolve) => { confirmEarlierWrite = resolve; });
  const heldResponse = new Promise((resolve) => { releaseEarlierWrite = resolve; });
  const holdEarlierWrite = async (route) => {
    if (route.request().method() !== "POST" || route.request().postDataJSON().values?.[settingsKey]?.prompt !== delayedPrompt) {
      return route.continue();
    }
    const response = await route.fetch();
    confirmEarlierWrite();
    await heldResponse;
    await route.fulfill({ response }).catch(() => {});
  };
  await first.route("**/api/workspace/state", holdEarlierWrite);
  await prompt(first).fill(delayedPrompt);
  await earlierWrite;
  await prompt(first).fill(generationPrompt);
  try {
    await first.reload();
    await first.waitForFunction(async ({ settingsKey, generationPrompt }) =>
      (await (await fetch("/api/workspace/state")).json())[settingsKey]?.prompt === generationPrompt,
    { settingsKey, generationPrompt });
  } finally { releaseEarlierWrite(); }
  await first.unroute("**/api/workspace/state", holdEarlierWrite);
  await first.locator("#startup-cover").waitFor({ state: "hidden" });
  assert.equal(await prompt(first).inputValue(), generationPrompt);
  await seeLoraPanel(first);
  await first.locator("#completion-sound").check();
  await first.locator("#add-lora").click();
  await first.locator("#lora-options button").filter({ hasText: loRA }).click();
  await first.waitForFunction(async ({ settingsKey, soundKey, generationPrompt, loRA }) => {
    const response = await fetch("/api/workspace/state");
    if (!response.ok) return false;
    const state = await response.json();
    return state[settingsKey]?.prompt === generationPrompt
      && state[settingsKey].loras?.[0]?.name === loRA && state[soundKey] === true;
  }, { settingsKey, soundKey, generationPrompt, loRA });

  await go(first, url, "image-edit");
  await prompt(first).fill(editPrompt);
  await first.locator("#compare-toggle").uncheck();
  await first.locator("#source-file").setInputFiles({ name: "draft.png", mimeType: "image/png", buffer: makePng(192, 256) });
  await image(first).waitFor();
  await first.waitForFunction(async ({ compareKey, editPrompt }) => {
    const response = await fetch("/api/workspace/state");
    if (!response.ok) return false;
    const state = await response.json();
    return state[compareKey] === false && Object.values(state).some((entry) => entry?.prompt === editPrompt);
  }, { compareKey, editPrompt });
  await first.context().close();

  await closeServer(app);
  app = makeApp();
  await listen(app, port);
  const second = await newPage(browser);
  await go(second, url, "image-generation");
  await seeLoraPanel(second);
  assert.equal(await prompt(second).inputValue(), generationPrompt);
  assert.equal(await second.locator("#completion-sound").isChecked(), true);
  assert.equal(await second.locator("#lora-list .lora-row").count(), 1);
  assert.equal(await second.locator("#lora-list .lora-row .lora-name").textContent(), "studio-portrait");
  assert.equal(await second.locator("#lora-list .lora-row input[type=checkbox]").isChecked(), true);
  await go(second, url, "image-edit");
  assert.equal(await prompt(second).inputValue(), editPrompt);
  assert.equal(await second.locator("#compare-toggle").isChecked(), false);
  await image(second).waitFor();
  assert.equal(await image(second).evaluate((element) => element.decode().then(() => element.naturalWidth)), 192);

  await second.locator("#app-settings-open").click();
  const settings = second.getByRole("dialog", { name: "Settings", exact: true });
  await settings.getByRole("switch", { name: "Remember prompts" }).uncheck();
  await settings.getByRole("switch", { name: "Remember media" }).uncheck();
  await settings.getByRole("button", { name: "Save changes" }).click();
  await settings.getByText("Changes saved.", { exact: true }).waitFor();
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  assert.equal(await prompt(second).inputValue(), editPrompt);
  assert.equal(await image(second).isVisible(), true);
  await second.reload();
  await second.locator("#startup-cover").waitFor({ state: "hidden" });
  assert.equal(await prompt(second).inputValue(), "");
  assert.equal(await image(second).isVisible(), false);
  await go(second, url, "image-generation");
  await seeLoraPanel(second);
  assert.equal(await prompt(second).inputValue(), "");
  assert.equal(await second.locator("#lora-list .lora-row").count(), 1);
  assert.deepEqual(errorMessages, []);
  console.log("Workspace persistence verified across a server restart and separate browser contexts.");
} finally {
  await browser?.close();
  await closeServer(app);
  for (const socket of mock.sockets) socket.destroy();
  await closeServer(mock.server);
  await fixture.cleanup();
}
