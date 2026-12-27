import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createApp, startOnboardingPreview } from "../server.mjs";
import { VIDEO_PACKS } from "../onboarding-model-sources.mjs";
import { InputError } from "../workflow.mjs";
import { createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const temporary = await realpath(tmpdir());
const fixture = await mkdtemp(join(temporary, "workflow-studio-onboarding-"));
const presetsFile = join(fixture, "presets.json");
const initialPresets = "{}\n";
await writeFile(presetsFile, initialPresets);

const alternateKlein = "KLEIN 9b/studio-edit.safetensors";
const mock = createMockComfy({ pruna: { models: [alternateKlein] } });
async function closeServer(server) {
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
}
async function startComfy(port = 0) {
  mock.server.listen(port, "127.0.0.1");
  await once(mock.server, "listening");
  return mock.server.address().port;
}
async function stopComfy() {
  for (const socket of mock.sockets) socket.destroy();
  await closeServer(mock.server);
}
const comfyPort = await startComfy();
await stopComfy();
const comfyUrl = `http://127.0.0.1:${comfyPort}`;
const detectedFolder = join(fixture, "Detected ComfyUI Portable");
const manualFolder = join(fixture, "Manual ComfyUI Portable");
const invalidFolder = join(fixture, "Missing ComfyUI");
let installation = null;
let discoveries = [detectedFolder];
const configuredFolders = [];
const app = createApp({
  comfyUrl, presetsFile,
  characterProfilesFile: join(fixture, "characters.json"),
  characterSwapDirectory: join(fixture, "character-swap"),
  imageLibraryDirectory: join(fixture, "pasted"),
  setup: {
    installation: async () => installation,
    findInstallations: async () => discoveries,
    configure: async (folder) => {
      if (![detectedFolder, manualFolder].includes(folder)) throw new InputError("Choose a valid ComfyUI Portable folder.");
      configuredFolders.push(folder);
      installation = folder;
      return installation;
    },
  },
});
app.listen(0, "127.0.0.1");
await once(app, "listening");
const studioUrl = `http://127.0.0.1:${app.address().port}`;
async function workspaceState(url) {
  const response = await fetch(url + "/api/workspace/state");
  assert.ok(response.ok, await response.clone().text());
  return response.json();
}
async function seedWorkspaceState(url, values) {
  const response = await fetch(url + "/api/workspace/state", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ values }),
  });
  assert.ok(response.ok, await response.text());
}
const committedTheme = async (page) => {
  const response = await page.request.get(new URL("/api/setup", page.url()).href);
  assert.ok(response.ok());
  return (await response.json()).theme;
};

let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge" });
  const errors = [];
  async function newPage() {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on("pageerror", (error) => errors.push(error.message));
    return page;
  }
  const dialog = (page) => page.locator("#setup-dialog");
  const cover = (page) => page.locator("#startup-cover");
  const path = (page) => page.locator("#setup-path");
  const ready = async (page) => {
    await cover(page).waitFor({ state: "hidden" });
    await page.locator(".studio-grid:not([data-workspace-booting])").waitFor();
  };
  const connected = (page) => page.getByText("ComfyUI connected", { exact: true }).waitFor();
  const waitingForComfy = async (page) => {
    await page.locator("#startup-cover[data-phase=connecting]").waitFor();
    await page.locator("#startup-cover-message").filter({ hasText: "Starting ComfyUI…" }).waitFor();
    assert.equal(await page.locator(".workspace").getAttribute("inert"), "");
    assert.equal(await page.locator("#connection-notice").isVisible(), false);
    assert.equal(await dialog(page).isVisible(), false);
  };
  const setupStatus = async () => (await fetch(studioUrl + "/api/setup")).json();

  const offlineSetup = await setupStatus();
  assert.equal(offlineSetup.connected, false);
  assert.equal(offlineSetup.needsSetup, true);

  const stale = await newPage();
  await stale.route("**/api/setup", (route) => route.fulfill({ json: { connected: false, comfyUrl, portable: false } }));
  await stale.goto(studioUrl);
  await dialog(stale).waitFor();
  await stale.getByText("Reopen Arcshift with the launcher to load the updated setup.", { exact: true }).waitFor();
  assert.equal(await stale.locator("#setup-search").isDisabled(), true);
  await stale.close();

  const fresh = await newPage();
  await fresh.goto(studioUrl);
  await dialog(fresh).waitFor();
  await cover(fresh).waitFor({ state: "hidden" });
  await fresh.waitForFunction((folder) => document.querySelector("#setup-path").value === folder, detectedFolder);
  await path(fresh).fill("");
  await fresh.locator("#setup-search").click();
  await fresh.waitForFunction((folder) => document.querySelector("#setup-path").value === folder, detectedFolder);
  const delayedDiscovery = Promise.withResolvers();
  await fresh.route("**/api/setup/installations", async (route) => {
    await delayedDiscovery.promise;
    await route.continue();
  }, { times: 1 });
  await fresh.locator("#setup-search").click();
  await fresh.locator('#setup-dialog[data-phase="searching"]').waitFor();
  await path(fresh).fill(manualFolder);
  delayedDiscovery.resolve();
  await fresh.locator("#setup-search:enabled").waitFor();
  assert.equal(await path(fresh).inputValue(), manualFolder);
  assert.equal(await dialog(fresh).getByRole("button", { name: "Explore offline" }).count(), 0);
  await fresh.keyboard.press("Escape");
  assert.equal(await dialog(fresh).isVisible(), true);
  await fresh.reload();
  await dialog(fresh).waitFor();
  await fresh.waitForFunction((folder) => document.querySelector("#setup-path").value === folder, detectedFolder);
  await path(fresh).fill(invalidFolder);
  await fresh.locator("#setup-connect").click();
  await fresh.locator("#setup-status").filter({ hasText: "Choose a valid ComfyUI Portable folder." }).waitFor();
  assert.equal(await dialog(fresh).isVisible(), true);
  assert.equal((await setupStatus()).needsSetup, true);
  assert.deepEqual(configuredFolders, []);

  await path(fresh).fill(manualFolder);
  const save = fresh.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/setup" && response.request().method() === "POST");
  await fresh.locator("#setup-connect").click();
  const saved = await save;
  assert.equal(saved.ok(), true);
  assert.deepEqual(await saved.json(), { installation: manualFolder });
  assert.equal((await setupStatus()).connected, false);
  assert.equal(await dialog(fresh).isVisible(), true);
  assert.deepEqual(configuredFolders, [manualFolder]);

  await startComfy(comfyPort);
  await dialog(fresh).waitFor({ state: "hidden" });
  await connected(fresh);
  await fresh.locator("#generate:enabled").waitFor();

  const returning = await newPage();
  const settingsKey = "workflow-studio.krea2.settings";
  const draft = "Keep the original workspace draft.";
  const originalSettings = { prompt: draft, width: 1280, height: 768 };
  await seedWorkspaceState(studioUrl, { [settingsKey]: originalSettings });
  await returning.goto(studioUrl);
  await ready(returning);
  await connected(returning);
  assert.equal(await dialog(returning).isVisible(), false);
  assert.equal(await returning.locator("#prompt").inputValue(), draft);
  assert.deepEqual((await workspaceState(studioUrl))[settingsKey], originalSettings);

  installation = null;
  discoveries = [manualFolder, detectedFolder];
  const online = await newPage();
  await online.addInitScript(() => localStorage.setItem("workflow-studio.krea2.firstRunSetup", '"complete"'));
  await online.goto(studioUrl);
  await dialog(online).waitFor();
  assert.equal((await setupStatus()).needsSetup, true);
  const choices = online.locator("#setup-installations");
  await choices.waitFor();
  await choices.selectOption(detectedFolder);
  await online.waitForFunction((folder) => document.querySelector("#setup-path").value === folder, detectedFolder);
  await online.locator("#setup-connect").click();
  await dialog(online).waitFor({ state: "hidden" });
  await connected(online);
  assert.deepEqual(configuredFolders, [manualFolder, detectedFolder]);
  assert.equal(await readFile(presetsFile, "utf8"), initialPresets);

  const progressFile = join(fixture, "onboarding.json");
  const createPersistedSetup = () => createApp({
    comfyUrl, presetsFile, setupProgressFile: progressFile, workspaceDirectory: join(fixture, "persisted-workspace"),
    setup: { installation: async () => manualFolder },
    resolveStoragePaths: async () => ({ input: fixture, output: fixture, models: fixture }),
  });
  let persistedSetup = createPersistedSetup();
  persistedSetup.listen(0, "127.0.0.1");
  await once(persistedSetup, "listening");
  try {
    const url = `http://127.0.0.1:${persistedSetup.address().port}`;
    await stopComfy();
    const existing = await newPage();
    await existing.emulateMedia({ reducedMotion: "reduce" });
    await existing.goto(url);
    await waitingForComfy(existing);
    assert.equal(await cover(existing).evaluate((element) => element.getAnimations({ subtree: true }).length), 0,
      "The startup cover honors reduced motion");
    await startComfy(comfyPort);
    await existing.locator('#setup-dialog[open][data-step="hardware"]').waitFor();
    await cover(existing).waitFor({ state: "hidden" });
    await existing.locator("#setup-hardware-continue:enabled").waitFor();
    await existing.close();

    const loraFolders = { global: true, folders: {} };
    const storage = { tabs: { post: { inputFolder: "", outputFolder: "Review", prefix: "Processed" } }, galleryFolder: "" };
    const model = "KREA 2/nested/other.safetensors";
    await writeFile(progressFile, JSON.stringify({
      stage: "complete",
      steps: {
        models: { files: [], preferences: { generation: { model } } },
        edit: { files: [], preferences: {} },
        video: { files: [], preferences: {} },
      },
      loraFolders, storage,
    }));
    await seedWorkspaceState(url, { [settingsKey]: originalSettings });
    const repair = await newPage();
    await repair.goto(url);
    const resumedTheme = repair.locator('#setup-dialog[open][data-step="theme"]');
    await resumedTheme.waitFor();
    assert.equal(await resumedTheme.getByRole("radio", { name: "Midnight", exact: true }).isChecked(), true);
    await resumedTheme.getByRole("radio", { name: "Retrowave", exact: true }).check();
    assert.equal(await repair.locator("html").getAttribute("data-theme"), "retrowave");
    await repair.locator("#setup-theme-continue").click();
    await repair.click("#setup-summary-open");
    await dialog(repair).waitFor({ state: "hidden" });
    await connected(repair);
    const completed = JSON.parse(await readFile(progressFile, "utf8"));
    assert.equal(completed.stage, "complete");
    assert.equal(completed.theme, "retrowave");
    assert.deepEqual(completed.loraFolders, loraFolders);
    assert.deepEqual(completed.storage, storage);
    await stopComfy();
    await repair.reload();
    await waitingForComfy(repair);
    const bootstrapReady = Promise.withResolvers();
    await repair.route((url) => url.pathname === "/api/bootstrap", async (route) => {
      await bootstrapReady.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await startComfy(comfyPort);
      await repair.locator("#startup-cover[data-phase=loading]").waitFor();
      await repair.locator("#startup-cover-message").filter({ hasText: "Loading workspace…" }).waitFor();
      assert.equal(await repair.locator(".workspace").getAttribute("inert"), "");
    } finally { bootstrapReady.resolve(); }
    await repair.locator("#startup-cover[data-phase=leaving]").waitFor({ state: "attached" });
    await ready(repair);
    await connected(repair);
    assert.equal(await repair.locator(".workspace").getAttribute("inert"), null);
    assert.equal(await dialog(repair).isVisible(), false);
    assert.equal(await repair.locator("#connection-notice").isVisible(), false);
    assert.equal(await repair.locator("#prompt").inputValue(), draft);
    assert.deepEqual((await workspaceState(url))[settingsKey], originalSettings);

    await repair.route("**/api/setup", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ json: { ...await response.json(), connected: false, launchError: "ComfyUI exited before it was ready." } });
    });
    await repair.reload();
    await repair.locator("#startup-cover[data-phase=error]").waitFor();
    await repair.locator("#startup-cover-message").filter({ hasText: "ComfyUI exited before it was ready." }).waitFor();
    assert.equal(await dialog(repair).isVisible(), false);
    await repair.unroute("**/api/setup");
    await repair.locator("#startup-cover-retry").click();
    await ready(repair);
    await connected(repair);

    await mkdir(join(fixture, "Gallery"));
    const settingsButton = repair.getByRole("button", { name: "Settings", exact: true });
    const settingsDialog = repair.getByRole("dialog", { name: "Settings", exact: true });
    const settingsNav = settingsDialog.getByRole("tablist", { name: "Settings sections" });
    const generalTab = settingsDialog.getByRole("tab", { name: "General" });
    const appearanceTab = settingsDialog.getByRole("tab", { name: "Appearance" });
    const comfyTab = settingsDialog.getByRole("tab", { name: "ComfyUI" });
    const lorasTab = settingsDialog.getByRole("tab", { name: "LoRA folders" });
    const storageTab = settingsDialog.getByRole("tab", { name: "Inputs & outputs" });
    const lightTheme = settingsDialog.getByRole("radio", { name: "Light", exact: true });
    const saveSettings = settingsDialog.getByRole("button", { name: "Save changes" });
    const outputMetadata = settingsDialog.getByRole("switch", { name: "Save output metadata" });

    await repair.emulateMedia({ reducedMotion: "reduce" });
    await settingsButton.click();
    await settingsDialog.waitFor();
    assert.equal(await settingsDialog.getByRole("switch", { name: "Remember prompts" }).isChecked(), true);
    assert.equal(await settingsDialog.getByRole("switch", { name: "Remember media" }).isChecked(), true);
    assert.equal(await outputMetadata.isChecked(), true);
    assert.equal(await settingsDialog.getByRole("combobox", { name: "Startup workspace" }).inputValue(), "generation");
    assert.equal(await settingsDialog.getByRole("switch", { name: "Generate shortcut" }).isChecked(), true);
    await appearanceTab.click();
    await lightTheme.check();
    assert.equal(await repair.locator("html").getAttribute("data-theme"), "light");
    assert.equal(await committedTheme(repair), "retrowave");
    await appearanceTab.press("ArrowDown");
    assert.equal(await comfyTab.getAttribute("aria-selected"), "true");
    assert.equal(await settingsDialog.evaluate((element) => element.getAnimations({ subtree: true }).length), 0,
      "Settings honors reduced motion when switching tabs");
    await repair.keyboard.press("Escape");
    await repair.click("#settings-discard [value=discard]");
    await settingsDialog.waitFor({ state: "hidden" });
    await repair.waitForFunction(() => document.documentElement.dataset.theme === "retrowave"
      && document.activeElement.id === "app-settings-open");
    assert.deepEqual(JSON.parse(await readFile(progressFile, "utf8")), completed);

    await repair.emulateMedia({ reducedMotion: "no-preference" });
    await settingsButton.click();
    await appearanceTab.click();
    await settingsDialog.locator('input[name="app-settings-theme"][value="retrowave"]:checked').waitFor();
    await lightTheme.check();
    await settingsDialog.locator(".app-settings-nav[data-tab-indicator]").waitFor();
    const initialIndicator = await settingsNav.evaluate((nav) => nav.style.getPropertyValue("--selection-y"));
    assert.ok(await settingsNav.evaluate((nav) => getComputedStyle(nav, "::before").transitionDuration
      .split(",").some((duration) => parseFloat(duration) > 0)));
    await appearanceTab.press("ArrowDown");
    assert.equal(await comfyTab.getAttribute("aria-selected"), "true");
    assert.ok(await comfyTab.evaluate((tab, previous) => {
      const current = tab.parentElement.style.getPropertyValue("--selection-y");
      return current === `${tab.offsetTop}px` && current !== previous;
    }, initialIndicator));
    assert.equal(await settingsDialog.locator("#app-settings-installation").textContent(), manualFolder);
    await lorasTab.click();
    await settingsDialog.getByRole("switch", { name: "Search all LoRA folders" }).uncheck();
    await settingsDialog.getByLabel("Krea 2", { exact: true }).fill("KREA/");
    await storageTab.click();
    await settingsDialog.getByRole("combobox", { name: "Workspace" }).selectOption("post");
    assert.equal(await settingsDialog.getByRole("textbox", { name: "Filename prefix" }).inputValue(), "Processed");
    await settingsDialog.getByRole("textbox", { name: "Filename prefix" }).fill("Desk");
    await settingsDialog.getByLabel("Library folder", { exact: true }).fill("Gallery");
    await generalTab.click();
    await outputMetadata.uncheck();
    await saveSettings.click();
    await settingsDialog.getByText("Changes saved.", { exact: true }).waitFor();
    const edited = JSON.parse(await readFile(progressFile, "utf8"));
    assert.equal(edited.stage, "complete");
    assert.deepEqual(edited.steps, completed.steps);
    assert.equal(edited.theme, "light");
    assert.equal(edited.saveOutputMetadata, false);
    assert.deepEqual(edited.loraFolders, { global: false, folders: { krea2: "KREA" } });
    assert.deepEqual(edited.storage, {
      tabs: { post: { inputFolder: "", outputFolder: "Review", prefix: "Desk" } }, galleryFolder: "Gallery",
    });
    await settingsDialog.getByRole("button", { name: "Close", exact: true }).click();
    await repair.reload();
    await connected(repair);
    assert.equal(await dialog(repair).isVisible(), false);
    assert.equal(await repair.locator("html").getAttribute("data-theme"), "light");
    assert.deepEqual((await workspaceState(url))[settingsKey], originalSettings);
    await settingsButton.click();
    await outputMetadata.and(repair.locator(":not(:checked)")).waitFor();
    await settingsDialog.getByRole("button", { name: "Close", exact: true }).click();
    await repair.locator("#inspector-tab-loras").click();
    assert.equal(await repair.locator(".lora-row").count(), 0);
    await repair.locator("#add-lora").click();
    await repair.locator("#lora-options button").first().click();
    assert.equal(await repair.locator(".lora-row").count(), 1);
    await repair.reload();
    await ready(repair);
    await repair.locator("#inspector-tab-loras").click();
    assert.equal(await repair.locator(".lora-row").count(), 1);
    await repair.locator("#inspector-tab-advanced").click();
    const modelSelect = repair.locator("#model");
    const alternative = await modelSelect.locator("option").evaluateAll((options, saved) => options.find(({ value }) => value !== saved)?.value, model);
    await modelSelect.selectOption(alternative);
    await repair.locator("#reset-settings").click();
    assert.equal(await modelSelect.inputValue(), model);
    assert.equal(await repair.locator("#prompt").inputValue(), draft);
    await repair.locator("#inspector-tab-loras").click();
    assert.equal(await repair.locator(".lora-row").count(), 0);
    assert.equal(await repair.locator("#lora-preset").inputValue(), "");
    await repair.close();

    const composer = await newPage();
    await composer.goto(`${url}/#image-edit`);
    await ready(composer);
    await connected(composer);
    const prompt = composer.locator("#prompt");
    const image = composer.locator('#source-pick[aria-busy="false"] #source-thumbnail');
    const composerSettings = composer.getByRole("button", { name: "Settings", exact: true });
    const settings = composer.getByRole("dialog", { name: "Settings", exact: true });
    const remember = settings.getByRole("switch", { name: "Remember prompts" });
    const rememberMedia = settings.getByRole("switch", { name: "Remember media" });
    const closeSettings = settings.getByRole("button", { name: "Close", exact: true });
    const saveRetention = async (enabled) => {
      await composerSettings.click();
      await remember.setChecked(enabled);
      await rememberMedia.setChecked(enabled);
      await settings.getByRole("button", { name: "Save changes" }).click();
      await settings.getByText("Changes saved.", { exact: true }).waitFor();
      await closeSettings.click();
    };
    const addImage = async (width) => {
      await composer.locator("#source-file").setInputFiles({ name: "source.png", mimeType: "image/png", buffer: makePng(width, 256) });
      await composer.waitForFunction((expected) => {
        const thumbnail = document.querySelector('#source-pick[aria-busy="false"] #source-thumbnail');
        return thumbnail?.naturalWidth === expected && !thumbnail.hidden;
      }, width);
    };
    const restart = async () => {
      const { port } = persistedSetup.address();
      await closeServer(persistedSetup);
      persistedSetup = createPersistedSetup();
      persistedSetup.listen(port, "127.0.0.1");
      await once(persistedSetup, "listening");
      await composer.reload();
      await ready(composer);
      await connected(composer);
    };
    await prompt.fill("Keep this edit prompt across a restart.");
    await composer.locator("#inspector-tab-advanced").click();
    const kleinModel = composer.locator("#model");
    await kleinModel.selectOption(alternateKlein);
    await composer.locator("#reset-settings").click();
    assert.equal(await kleinModel.inputValue(), "flux-2-klein-9b-fp8.safetensors");
    assert.equal(await prompt.inputValue(), "Keep this edit prompt across a restart.");
    await addImage(192);
    await restart();
    assert.equal(await prompt.inputValue(), "Keep this edit prompt across a restart.");
    await image.waitFor({ state: "visible" });
    assert.equal(await image.evaluate((thumbnail) => thumbnail.decode().then(() => thumbnail.naturalWidth)), 192);

    await saveRetention(false);
    assert.equal(await prompt.inputValue(), "Keep this edit prompt across a restart.");
    assert.equal(await image.isVisible(), true);
    await prompt.fill("Use this edit prompt for this session.");
    await addImage(224);
    await restart();
    assert.equal(await prompt.inputValue(), "");
    assert.equal(await image.isVisible(), false);
    await composerSettings.click();
    await remember.and(composer.locator(":not(:checked)")).waitFor();
    await closeSettings.click();

    await prompt.fill("Keep the new draft when I turn the setting back on.");
    await addImage(256);
    await saveRetention(true);
    await restart();
    assert.equal(await prompt.inputValue(), "Keep the new draft when I turn the setting back on.");
    await image.waitFor({ state: "visible" });
    assert.equal(await image.evaluate((thumbnail) => thumbnail.decode().then(() => thumbnail.naturalWidth)), 256);

    // Load a new document so these checks exercise startup and explicit deep links.
    const reopen = async (hash = "") => {
      await composer.goto("about:blank");
      await composer.goto(url + "/" + hash);
      await ready(composer);
      await connected(composer);
    };
    await reopen();
    assert.equal(new URL(composer.url()).hash, "#image-generation");
    const shortcutHint = composer.locator("#generate-shortcut-hint");
    await shortcutHint.waitFor();
    const form = composer.locator("#generation-form");
    const observeSubmissions = () => form.evaluate((element) => {
      element.dataset.submitCount = "0";
      element.addEventListener("submit", (event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        element.dataset.submitCount = String(Number(element.dataset.submitCount) + 1);
      }, { capture: true });
    });
    await observeSubmissions();
    await prompt.fill("Check the generate shortcut.");
    await prompt.press("Control+Enter");
    assert.equal(await form.getAttribute("data-submit-count"), "1");

    await composerSettings.click();
    await settings.getByRole("combobox", { name: "Startup workspace" }).selectOption("last");
    await settings.getByRole("switch", { name: "Generate shortcut" }).uncheck();
    await remember.uncheck();
    await settings.getByRole("button", { name: "Save changes" }).click();
    await settings.getByText("Changes saved.", { exact: true }).waitFor();
    await closeSettings.click();
    await shortcutHint.waitFor({ state: "hidden" });
    await prompt.press("Control+Enter");
    await prompt.press("Meta+Enter");
    assert.equal(await form.getAttribute("data-submit-count"), "1");
    await composer.locator("#generate").click();
    assert.equal(await form.getAttribute("data-submit-count"), "2");

    await composer.getByRole("link", { name: "Image Edit", exact: true }).click();
    const workflow = composer.locator("#workflow-select");
    await workflow.locator('option[value="klein"]').waitFor({ state: "attached" });
    await workflow.selectOption("h3-image");
    await composer.waitForURL("**/#image-edit-h3");
    await form.and(composer.locator('[aria-label="MiniMax H3 Image settings"]')).waitFor({ state: "attached" });
    await reopen();
    assert.equal(new URL(composer.url()).hash, "#image-edit-h3");
    assert.equal(await workflow.inputValue(), "h3-image");
    assert.equal(await prompt.inputValue(), "");
    assert.equal(await shortcutHint.isVisible(), false);
    await reopen("#image-generation");
    assert.equal(new URL(composer.url()).hash, "#image-generation");
    const generateShortcut = settings.getByRole("switch", { name: "Generate shortcut" });
    await composerSettings.click();
    await generateShortcut.and(composer.locator(":not(:checked)")).waitFor();
    await generateShortcut.check();
    await settings.getByRole("button", { name: "Save changes" }).click();
    await settings.getByText("Changes saved.", { exact: true }).waitFor();
    await closeSettings.click();
    await shortcutHint.waitFor();
    await observeSubmissions();
    await prompt.fill("Check the shortcut after re-enabling it.");
    await prompt.press("Meta+Enter");
    assert.equal(await form.getAttribute("data-submit-count"), "1");
    await composer.close();
  } finally { if (persistedSetup.listening) await closeServer(persistedSetup); }

  const focused = await startOnboardingPreview();
  try {
    const page = await newPage();
    const origin = "http://127.0.0.1:" + focused.address().port;
    const get = async (path) => (await page.request.get(origin + path)).json();
    const click = (id) => page.click("#setup-" + id);
    const step = (id) => page.locator('#setup-dialog[open][data-step="' + id + '"]').waitFor();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 740 });
    await page.route("**/api/setup/hardware", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      await route.fulfill({ json: { hardware: { disk: 1024 ** 3, vram: 8 * 1024 ** 3 } } });
    });
    await page.goto(origin);
    await page.locator('#setup-dialog[data-phase="found"]').waitFor();
    await click("connect");
    await click("hardware-continue");
    await step("goals");
    assert.ok(await dialog(page).evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth));
    await page.uncheck("#setup-goal-options input[value=generation]");
    await page.check("#setup-goal-options input[value=video]");
    await page.locator("#setup-goals-status").getByText(/480p/).waitFor();
    await click("goals-continue");
    await page.locator("#setup-models-status").getByText(/Not enough free space/).waitFor();
    assert.equal(await page.locator("#setup-models-download").isDisabled(), true);
    assert.deepEqual(await page.locator("#setup-model-packs article").evaluateAll((cards) => cards.map((card) => card.dataset.pack)),
      ["h3-video", "h3-reference"]);
    await page.unroute("**/api/setup/hardware");
    await page.setViewportSize({ width: 1366, height: 768 });
    await click("models-locate");
    await page.waitForSelector("#setup-models-download:enabled");
    await click("models-download");
    await click("models-continue");
    await click("optional-continue");
    await click("loras-continue");
    await click("storage-continue");
    await click("theme-continue");
    await page.waitForSelector("#setup-summary-open:enabled");
    assert.equal(await page.locator("#setup-results input:checked").inputValue(), "video");
    assert.equal(await page.locator("#setup-results [data-ready]").count(), 1);
    await click("summary-open");
    await page.waitForURL("**/#video-generation");
    await dialog(page).waitFor({ state: "hidden" });
    await ready(page);
    assert.equal(await page.locator("#workspace-model-cover").isVisible(), false);
    await page.locator("#prompt").fill("Preserve this video draft");
    const previous = await get("/api/setup");
    const originalStorage = await get("/api/setup/storage");
    const reopen = async () => {
      await page.click("#app-settings-open");
      await page.click("#app-settings-wizard");
      await step("hardware");
      await click("hardware-continue");
      await step("goals");
      assert.equal(await page.isChecked("#setup-goal-options input[value=video]"), true);
      await page.check('#setup-goal-options input[value="video-edit"]');
      await click("goals-continue");
      await page.waitForSelector("#setup-models-skip:enabled");
    };
    await reopen();
    await click("models-skip");
    await click("optional-continue");
    await page.uncheck("#setup-lora-global");
    await page.fill('#setup-loras input[data-lora-folder="h3-video"]', "Other/");
    await click("loras-continue");
    await click("storage-continue");
    await page.check("#setup-theme input[value=light]");
    await click("theme-continue");
    await page.waitForSelector("#setup-summary-open:enabled");
    await page.locator("#setup-results").getByText(/Missing checkpoint.*SAM 3.1/).waitFor();
    await page.keyboard.press("Escape");
    await dialog(page).waitFor({ state: "hidden" });
    assert.deepEqual(await get("/api/setup"), previous, "closing a reopened wizard keeps the previous setup");
    assert.equal(await page.locator("#prompt").inputValue(), "Preserve this video draft");
    await page.route("**/api/setup/image-models?*", async (route) => {
      const response = await route.fetch();
      const data = await response.json();
      data.nodeRestartAvailable = true;
      const node = data.packs.find((pack) => pack.id === "video-edit").nodePacks[0];
      Object.assign(node, { installed: false, restartRequired: true });
      await route.fulfill({ response, json: data });
    }, { times: 1 });
    await page.route("**/api/restart", (route) => route.fulfill({ json: { instanceId: "before-test-restart" } }));
    await reopen();
    const restarted = page.waitForEvent("load");
    await click("nodes-restart");
    await restarted;
    await step("models");
    await page.waitForSelector("#setup-models-skip:enabled");
    assert.equal(await page.getByRole("switch", { name: "Install Video Edit" }).isChecked(), true);
    assert.equal(await page.evaluate(() => history.state?.setupRestart), undefined);
    await click("models-skip");
    await click("optional-continue");
    assert.equal(await page.isChecked("#setup-lora-global"), true);
    await click("loras-continue");
    await click("storage-continue");
    await click("theme-continue");
    await click("summary-review");
    await click("models-download");
    await click("models-continue");
    await click("optional-continue");
    await step("summary");
    await page.waitForSelector("#setup-summary-open:enabled");
    assert.equal(await page.locator("#setup-results [data-ready]").count(), 2);
    await page.check('#setup-results input[value="video-edit"]');
    await click("summary-open");
    await page.waitForURL("**/#video-edit");
    await dialog(page).waitFor({ state: "hidden" });
    assert.equal(await page.locator("#workspace-model-cover").isVisible(), false);
    assert.equal((await get("/api/setup")).theme, previous.theme);
    assert.deepEqual((await get("/api/setup/storage")).storage, originalStorage.storage);
    await page.getByRole("link", { name: "Video Generation", exact: true }).click();
    await page.waitForURL("**/#video-generation");
    await page.waitForFunction(() => document.querySelector("#prompt").value === "Preserve this video draft");
    await page.close();
  } finally { await closeServer(focused); }

  const linked = await startOnboardingPreview();
  try {
    const page = await newPage();
    const click = (id) => page.click("#setup-" + id);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`http://127.0.0.1:${linked.address().port}/#post-processing`);
    await page.locator('#setup-dialog[data-phase="found"]').waitFor();
    await click("connect");
    await click("hardware-continue");
    assert.equal(await page.isChecked("#setup-goal-options input[value=post]"), true);
    await click("goals-continue");
    await page.waitForSelector("#setup-models-continue:enabled");
    assert.equal(await page.isVisible("#setup-models-download"), false);
    await click("models-continue");
    await page.locator("#setup-extras").getByText("Background audio", { exact: true }).waitFor();
    await click("optional-continue");
    await page.waitForSelector("#setup-storage:visible");
    assert.equal(await page.inputValue("#setup-storage-workflow"), "post");
    await click("storage-continue");
    await click("theme-continue");
    await click("summary-review");
    await click("models-back");
    await page.check("#setup-goal-options input[value=video]");
    await click("goals-continue");
    await page.getByRole("switch", { name: "Install MiniMax H3 Video" }).uncheck();
    await page.getByRole("switch", { name: "Install Video with references" }).check();
    await click("models-download");
    await click("models-continue");
    await click("optional-continue");
    await page.waitForSelector("#setup-summary-open:enabled");
    assert.equal(await page.inputValue("#setup-results input:checked"), "post", "an explicit workspace link takes precedence");
    await page.check("#setup-results input[value=video]");
    await click("summary-open");
    await page.waitForURL("**/#video-generation");
    await dialog(page).waitFor({ state: "hidden" });
    assert.equal(await page.inputValue("#video-mode :checked"), "ref2va");
    assert.equal(await page.locator("#workspace-model-cover").isVisible(), false);
    await page.close();
  } finally { await closeServer(linked); }

  const videoModelsDirectory = join(fixture, "preview-models");
  const videoCheckpoint = VIDEO_PACKS[0].files[0].filename;
  const videoDiffusion = join(videoModelsDirectory, "diffusion_models", "H3");
  await mkdir(videoDiffusion, { recursive: true });
  await writeFile(join(videoDiffusion, videoCheckpoint), "installed model fixture");
  const loraFolder = join(videoModelsDirectory, "loras", "KREA", "Portraits");
  await mkdir(loraFolder, { recursive: true });
  await writeFile(join(loraFolder, "fixture.safetensors"), "installed LoRA fixture");
  const deepLoraFolder = "H3/Video/Motion/Camera/Travel/Tracking";
  await mkdir(join(videoModelsDirectory, "loras", ...deepLoraFolder.split("/")), { recursive: true });
  const storagePaths = { input: join(fixture, "input"), output: join(fixture, "output") };
  const libraryRoots = { input: join(fixture, "library-input"), output: join(fixture, "library-output") };
  await Promise.all([mkdir(join(libraryRoots.input, "pasted"), { recursive: true }), mkdir(libraryRoots.output)]);
  const directoryLink = process.platform === "win32" ? "junction" : "dir";
  await Promise.all(Object.entries(storagePaths).map(([type, path]) => symlink(libraryRoots[type], path, directoryLink)));
  const preview = await startOnboardingPreview({ modelsDirectory: videoModelsDirectory, storagePaths });
  try {
    const page = await newPage();
    await page.goto(`http://127.0.0.1:${preview.address().port}`);
    await page.locator('#setup-dialog[data-phase="found"]').waitFor();
    await page.getByRole("button", { name: "Save and start" }).click();
    await page.getByText("24 GiB VRAM", { exact: true }).waitFor();
    await page.locator("#setup-hardware-continue").click();
    await page.waitForFunction(() => document.querySelector("#setup-dialog").getAnimations()
      .some(({ transitionProperty }) => transitionProperty === "width"));
    const goals = page.locator("#setup-goal-options");
    await goals.waitFor();
    assert.equal(await goals.locator("input").count(), 6);
    await goals.locator("input[value=generation]").uncheck();
    assert.equal(await page.locator("#setup-goals-continue").isDisabled(), true);
    await goals.locator("input[value=generation]").check();
    await page.click("#setup-goals-continue");
    const kreaToggle = page.getByRole("switch", { name: "Install Krea 2", exact: true });
    await kreaToggle.waitFor();
    assert.equal(await page.locator("[data-setup-step][aria-current=step]").getAttribute("data-setup-step"), "models");
    assert.equal(await page.evaluate(() => document.activeElement.id), "setup-models-title");
    await page.reload();
    await kreaToggle.waitFor();
    assert.equal(await kreaToggle.isChecked(), true);
    const h3Toggle = page.getByRole("switch", { name: "Install MiniMax H3 Image", exact: true });
    assert.equal(await h3Toggle.isChecked(), false);
    assert.equal(await page.locator("#setup-models-continue").isDisabled(), true);
    assert.equal(await page.locator('#setup-model-packs .setup-model-source[href^="https://huggingface.co/"]').count(), 7);
    assert.equal(await page.locator(".setup-model-source-date[datetime]").count(), 7);
    const krea = page.locator(".setup-model-pack").filter({ has: kreaToggle });
    assert.equal(await krea.locator(".setup-file-check input:checked").count(), 3);
    const kroma = krea.getByRole("checkbox", { name: "Select Kroma Turbo OPD (W8A8)", exact: true });
    await kroma.uncheck();
    await krea.getByRole("checkbox", { name: "Select Qwen3-VL 4B (FP8)", exact: true }).uncheck();
    assert.equal(await kreaToggle.isChecked(), true);
    assert.equal(await krea.locator(".setup-file-check input:checked").count(), 1);
    assert.equal(await krea.getAttribute("data-ready"), null);
    assert.equal(await page.locator("#setup-models-continue").isDisabled(), true);
    await page.locator("#setup-models-status").getByText(/still needs checkpoint, text encoder/).waitFor();
    await kreaToggle.uncheck();
    assert.equal(await krea.locator(".setup-file-check input:checked").count(), 0);
    await kreaToggle.check();
    assert.equal(await krea.locator(".setup-file-check input:checked").count(), 3);
    await kroma.uncheck();
    await krea.getByRole("checkbox", { name: "Select Krea 2 Turbo (official FP8)" }).check();
    await page.locator("#setup-models-locate").click();
    await krea.getByText(/^Missing checkpoint ·/).waitFor();
    assert.equal(await kroma.isChecked(), false);
    await page.locator("#setup-models-download").click();
    const officialProgress = page.getByRole("progressbar", { name: "Download progress for Krea 2 Turbo (official FP8)", exact: true });
    await officialProgress.waitFor();
    await page.waitForFunction(() => Array.from(document.querySelectorAll(".setup-model-file-progress"))
      .some((bar) => !bar.hidden && bar.value > 0 && bar.value < 100));
    await page.locator("#setup-models-continue:enabled").waitFor();
    assert.equal(await officialProgress.evaluate((bar) => bar.value), 100);
    assert.equal(await krea.getAttribute("data-ready"), "");
    assert.equal(await krea.getByRole("progressbar", { name: "Download progress for Kroma Turbo OPD (W8A8)", exact: true }).count(), 0);
    assert.equal(await krea.locator(".setup-model-file-status").getByText("Missing", { exact: true }).count(), 1);
    await page.click("#setup-models-back");
    for (const goal of ["edit", "video", "character", "video-edit", "post"]) await goals.locator("input[value='" + goal + "']").check();
    await page.click("#setup-goals-continue");
    await h3Toggle.check();
    assert.equal(await h3Toggle.count(), 1, "H3 Image is shared by generation and editing");
    const swap = page.getByRole("switch", { name: "Install Character Swap", exact: true });
    assert.equal(await swap.isChecked(), false);
    await page.getByRole("switch", { name: "Install Qwen Image 2.1" }).uncheck();
    const videoToggle = page.getByRole("switch", { name: "Install MiniMax H3 Video", exact: true });
    const video = page.locator('article[data-pack="h3-video"]');
    assert.equal(await videoToggle.isChecked(), true);
    assert.equal(await page.getByRole("switch", { name: "Install Video with references" }).isChecked(), false);
    const installedModel = video.locator(".setup-model-file").filter({ hasText: videoCheckpoint });
    assert.equal(await installedModel.getByText("Installed", { exact: true }).count(), 1);
    await page.reload();
    await videoToggle.waitFor();
    assert.equal(await videoToggle.isChecked(), true);
    assert.equal(await h3Toggle.isChecked(), true);
    assert.equal(await page.getByRole("switch", { name: "Install Qwen Image 2.1" }).isChecked(), false);
    const edit = page.locator('article[data-pack="video-edit"]');
    assert.equal(await edit.locator(".setup-file-check input:checked").count(), 6);
    await edit.locator(".setup-node-section summary").click();
    await edit.getByText("H3 One-Click Swap", { exact: true }).waitFor();
    const simulated = page.waitForRequest((request) => request.method() === "POST"
      && new URL(request.url()).searchParams.get("stage") === "workspaces");
    await page.locator("#setup-models-download").click();
    const ids = (await simulated).postDataJSON().files;
    assert.deepEqual(ids.sort(), ["h3-image-model", "h3-image-text-encoder", "h3-image-vae", "h3-ref2va",
      "h3-video-vae", "h3-video-audio-vae", "sam3.1"].sort(), "only missing files, shared models once");
    const audioProgress = video.getByRole("progressbar", { name: "Download progress for MiniMax H3 Audio VAE", exact: true });
    await audioProgress.waitFor();
    await page.locator("#setup-models-continue:enabled").waitFor();
    assert.equal(await audioProgress.evaluate((bar) => bar.value), 100);
    assert.equal(await installedModel.getByRole("progressbar").count(), 0);
    assert.equal(await edit.getAttribute("data-ready"), "");
    await page.locator("#setup-models-continue").click();
    const optionalStep = page.locator('#setup-dialog[data-step="optional"]');
    await optionalStep.waitFor();
    await page.locator("#setup-extras").getByText(/Low VRAM/).waitFor({ state: "attached" });
    await page.locator("#setup-extras").getByText(/RTX VSR/).waitFor({ state: "attached" });
    await page.click("#setup-optional-continue");
    const lorasStep = page.locator('#setup-dialog[data-step="loras"]');
    await lorasStep.waitFor();
    const globalLoras = page.locator("#setup-lora-global");
    const customLoras = page.locator("#setup-lora-custom");
    assert.equal(await globalLoras.isChecked(), true);
    assert.equal(await customLoras.isVisible(), false);
    await globalLoras.uncheck();
    await customLoras.waitFor();
    const loraSuggestions = page.locator("#setup-lora-suggestions option");
    const kreaSuggestion = page.locator('#setup-lora-suggestions option[value="KREA/"]');
    await kreaSuggestion.waitFor({ state: "attached" });
    assert.deepEqual(await loraSuggestions.evaluateAll((options) => options.map((option) => option.value)), ["H3/", "KREA/"]);
    const kreaFolder = page.locator('[data-lora-folder="krea2"]');
    await kreaFolder.fill(await kreaSuggestion.getAttribute("value"));
    const videoLoraFolder = page.locator('[data-lora-folder="h3-video"]');
    await videoLoraFolder.fill(`${deepLoraFolder}/*`);
    await page.locator("#setup-loras-back").click();
    await optionalStep.waitFor();
    await page.click("#setup-optional-continue");
    await lorasStep.waitFor();
    assert.equal(await globalLoras.isChecked(), false);
    assert.equal(await kreaFolder.inputValue(), "KREA/");
    await page.locator("#setup-loras-continue").click();
    const storageStep = page.locator('#setup-dialog[data-step="storage"]');
    await storageStep.waitFor();
    const { loraFolders } = await page.evaluate(() => fetch("/api/setup").then((response) => response.json()));
    assert.deepEqual(loraFolders, { global: false, folders: { krea2: "KREA", "h3-video": deepLoraFolder } });
    await page.reload();
    await storageStep.waitFor();
    await page.locator("#setup-storage-back").click();
    await lorasStep.waitFor();
    assert.equal(await kreaFolder.inputValue(), "KREA/");
    assert.equal(await videoLoraFolder.inputValue(), `${deepLoraFolder}/`);
    await kreaSuggestion.waitFor({ state: "attached" });
    assert.deepEqual(await loraSuggestions.evaluateAll((options) => options.map((option) => option.value)), ["H3/", "KREA/"]);
    await page.locator("#setup-loras-continue").click();
    await storageStep.waitFor();
    await page.waitForFunction(({ input, output }) =>
      document.querySelector("#setup-storage-input").textContent === input &&
      document.querySelector("#setup-storage-output").textContent === output, libraryRoots);
    await page.locator('#setup-storage-input-suggestions option[value="pasted"]').waitFor({ state: "attached" });
    assert.equal(await page.locator("#setup-storage-gallery-folder").getAttribute("placeholder"), "pasted (current library)");
    const customStorage = page.locator("#setup-storage-custom");
    assert.equal(await customStorage.evaluate((item) => item.open), false);
    await customStorage.locator("summary").click();
    assert.equal(await page.locator("#setup-storage-input-folder").isVisible(), false);
    await page.locator("#setup-storage-workflow").selectOption("video");
    await page.locator("#setup-storage-input-folder").fill("Frames");
    await page.locator("#setup-storage-output-folder").fill("Clips/Approved");
    await page.locator("#setup-storage-prefix").fill("Take");
    await page.getByText("output/Clips/Approved/Take_00001.mp4", { exact: true }).waitFor();
    await page.locator("#setup-storage-gallery-folder").fill("Library/Portraits");
    await page.locator("#setup-storage-back").click();
    await lorasStep.waitFor();
    await page.locator("#setup-loras-continue").click();
    await storageStep.waitFor();
    assert.equal(await page.locator("#setup-storage-prefix").inputValue(), "Take");
    const saveStorage = page.waitForRequest((request) => request.method() === "POST"
      && new URL(request.url()).pathname === "/api/setup/finish" && request.postDataJSON()?.stage === "storage");
    await page.locator("#setup-storage-continue").click();
    const storage = (await saveStorage).postDataJSON().storage;
    assert.deepEqual(storage.tabs.video, { inputFolder: "Frames", outputFolder: "Clips/Approved", prefix: "Take" });
    assert.equal(storage.galleryFolder, "Library/Portraits");
    const themeStep = page.locator('#setup-dialog[data-step="theme"]');
    await themeStep.waitFor();
    assert.equal(await themeStep.getByRole("radio").count(), 3);
    assert.equal(await themeStep.getByRole("radio", { name: "Midnight", exact: true }).isChecked(), true);
    const palette = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--workspace").trim());
    const midnight = await palette();
    const committed = await committedTheme(page);
    await themeStep.getByRole("radio", { name: "Light", exact: true }).check();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
    const light = await palette();
    assert.notEqual(light, midnight);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), "light");
    await themeStep.getByRole("radio", { name: "Retrowave", exact: true }).check();
    assert.equal(await page.locator("html").getAttribute("data-theme"), "retrowave");
    assert.notEqual(await palette(), midnight);
    assert.notEqual(await palette(), light);
    assert.equal(await committedTheme(page), committed);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator("#setup-theme-back").click();
    await storageStep.waitFor();
    assert.equal(await storageStep.evaluate((dialog) =>
      dialog.getAnimations({ subtree: true }).some(({ id }) => id === "tab-content")), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), "setup-storage-title");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.locator("#setup-storage-continue").click();
    await themeStep.waitFor();
    assert.equal(await themeStep.getByRole("radio", { name: "Retrowave", exact: true }).isChecked(), true);
    await page.locator("#setup-theme-continue").click();
    await page.waitForSelector("#setup-summary-open:enabled");
    assert.equal(await page.locator("#setup-results input:checked").inputValue(), "generation");
    await page.click("#setup-summary-open");
    await dialog(page).waitFor({ state: "hidden" });
    await connected(page);
    assert.equal(await committedTheme(page), "retrowave");
    await page.reload();
    await connected(page);
    assert.equal(await page.locator("html").getAttribute("data-theme"), "retrowave");
    const cover = page.locator("#workspace-model-cover");
    assert.equal(await cover.isVisible(), false);
    const workflow = page.locator("#workflow-select");
    await workflow.selectOption("h3-image");
    await page.waitForURL("**/#image-generation-h3");
    await page.locator("#generation-form:not([inert])").waitFor();
    assert.equal(await cover.isVisible(), false);

    await page.getByRole("link", { name: "Image Edit", exact: true }).click();
    await page.locator('#workflow-select option[value="klein"]').waitFor({ state: "attached" });
    await workflow.selectOption("h3-image");
    await page.waitForURL("**/#image-edit-h3");
    await page.locator("#generation-form:not([inert])").waitFor();
    assert.equal(await cover.isVisible(), false);
    await workflow.selectOption("klein");
    await page.waitForURL("**/#image-edit");

    await page.getByRole("link", { name: "Character", exact: true }).click();
    await page.getByRole("link", { name: "Character Swap MiniMax H3 Image" }).click();
    await cover.getByRole("heading", { name: "Character Swap LoRA missing" }).waitFor();
    await cover.getByRole("button", { name: "Set up LoRA" }).click();
    const swapSetup = page.locator("#workspace-model-recovery");
    await swapSetup.getByRole("link", { name: "Open Hugging Face for Character Swap LoRA in a new tab", exact: true }).waitFor();
    assert.equal(await swapSetup.locator("#model-recovery-files .setup-model-file").count(), 1);
    const swapDownload = page.waitForRequest((request) => request.method() === "POST"
      && new URL(request.url()).pathname === "/api/setup/image-models"
      && new URL(request.url()).searchParams.get("stage") === "character-swap");
    await swapSetup.getByRole("button", { name: "Simulate download" }).click();
    assert.deepEqual((await swapDownload).postDataJSON().files, ["h3-image-character-swap-lora"]);
    await swapSetup.waitFor({ state: "hidden" });
    await cover.waitFor({ state: "hidden" });

    const expand = page.getByRole("switch", { name: "Expand prompt", exact: true });
    const swapNotice = page.locator("#swap-model-notice");
    await expand.waitFor();
    assert.equal(await swapNotice.isVisible(), false);
    await expand.check();
    const refreshModels = swapNotice.getByRole("button", { name: "Refresh models" });
    const refreshedSwap = page.waitForResponse((response) =>
      new URL(response.url()).searchParams.get("panel") === "character-swap" && response.ok());
    await refreshModels.click();
    await refreshedSwap;
    await refreshModels.waitFor();
    await expand.uncheck();
    await swapNotice.waitFor({ state: "hidden" });
    await page.getByRole("link", { name: "Image Edit", exact: true }).click();
    await cover.waitFor();
    await cover.getByText("Klein 9B", { exact: false }).waitFor();
    assert.equal(await page.locator("#generate").isDisabled(), true);
    await page.getByRole("link", { name: "Video Generation", exact: true }).click();
    await page.waitForURL(/#video-generation$/);
    await cover.waitFor({ state: "hidden" });
    await page.getByRole("link", { name: "Image Edit", exact: true }).click();
    await cover.waitFor();
    await page.locator("#workspace-model-setup").click();
    const recovery = page.locator("#workspace-model-recovery");
    await recovery.waitFor();
    await recovery.getByRole("link", { name: /Hugging Face for FLUX.2 Klein/ }).waitFor();
    await recovery.getByRole("button", { name: "Check again" }).click();
    await recovery.getByText("Some files are still needed for this workflow.").waitFor();
    await recovery.getByRole("button", { name: "Simulate download" }).click();
    await recovery.getByRole("progressbar", { name: /FLUX.2 Klein/ }).waitFor();
    await recovery.waitFor({ state: "hidden" });
    await cover.waitFor({ state: "hidden" });
    await page.close();
  } finally { await closeServer(preview); }

  assert.deepEqual(errors, []);
  console.log("Onboarding browser checks passed: discovery, resume, goal selection, disk limits, shared downloads, references, video editing, post-only setup, deep links, reopening, draft retention, global settings and model recovery.");
} finally {
  await browser?.close();
  await closeServer(app);
  if (mock.server.listening) await stopComfy();
  const target = await realpath(fixture);
  assert.equal(dirname(target), temporary);
  await rm(target, { recursive: true, force: true });
}
