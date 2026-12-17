import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createApp } from "../server.mjs";
import { CHARACTER_SWAP_MODELS } from "../character-swap.mjs";
import { createImageLibraryFixture, createMockComfy } from "./mock-comfy.mjs";
import { makePng } from "./png.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const { directory, cleanup } = await createImageLibraryFixture();
const mock = createMockComfy({ pruna: {
  models: ["minimax_h3_ref2va_pruned_bf16.safetensors", CHARACTER_SWAP_MODELS.model],
  textEncoders: [CHARACTER_SWAP_MODELS.textEncoder], vaes: [CHARACTER_SWAP_MODELS.vae], loras: [CHARACTER_SWAP_MODELS.lora],
} });
mock.server.listen(0, "127.0.0.1");
await once(mock.server, "listening");
const app = createApp({ comfyUrl: "http://127.0.0.1:" + mock.server.address().port,
  characterSwapDirectory: join(directory, "characters"), workspaceDirectory: directory });
app.listen(0, "127.0.0.1");
await once(app, "listening");
let browser;
try {
  browser = await chromium.launch({ channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge" });
  const page = await browser.newPage({ viewport: { width: 1540, height: 940 } });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const shot = async name => {
    if (process.env.STUDIO_QA_ARTIFACTS) await page.screenshot({ path: join(process.env.STUDIO_QA_ARTIFACTS, name + ".png"), animations: "disabled" });
  };
  const image = (width) => ({ name: width + ".png", mimeType: "image/png", buffer: makePng(width, 256) });
  const mode = async value => {
    await page.click("#inspector-tab-input");
    await page.check(`#video-mode [value=${value}]`);
  };
  const generate = async () => {
    const pending = page.waitForResponse(response => response.url().endsWith("/api/generate"));
    await page.click("#generate");
    const response = await pending;
    assert.ok(response.ok(), await response.text());
    return mock.jobs.get((await response.json()).id).graph;
  };
  await page.goto("http://127.0.0.1:" + app.address().port + "/#video-generation");
  await page.locator("#startup-cover").waitFor({ state: "hidden" });
  for (const value of ["i2va", "t2va"]) {
    await mode(value);
    assert.equal(await page.isVisible("#swap-character"), false);
  }
  await mode("ref2va");
  await page.click("#swap-profile-create");
  await page.fill("#swap-profile-name-input", "Robin");
  await page.setInputFiles("#swap-profile-files", [image(176), image(208)]);
  await page.click("#swap-profile-save");
  await page.getByText("Robin", { exact: true }).first().waitFor();
  await page.click("#video-character-tag");
  assert.equal((await page.inputValue("#prompt")).trim(), "<Picture 1>");
  await page.fill("#prompt", "The person in <Picture 1> turns around.");
  const mosaic = await generate();
  assert.equal(mosaic.h3_conditioning.class_type, "MiniMaxH3ReferenceToVideo");
  assert.ok(mosaic.h3_ref_image_0 && !mosaic.h3_ref_image_1);
  await page.click("#video-character-remove");
  assert.equal(await page.isDisabled("#generate"), true);
  await page.click("#swap-profile-pick");
  await page.locator("#swap-picker-grid button").click();
  await page.click("#swap-profile-edit");
  await page.check('[name="swap-identity-mode"][value="individual"]');
  assert.deepEqual(await page.locator("#swap-identity-grid .swap-picture-number").allTextContents(), ["<Picture 1>", "<Picture 2>"]);
  await page.click("#swap-profile-save");
  await page.locator("#swap-profile-dialog").waitFor({ state: "hidden" });
  await page.setInputFiles("#ref-first-frame-file", image(320));
  await page.locator("#ref-first-frame-pick img").waitFor();
  await page.setInputFiles("#video-ref-files", image(224));
  await page.locator("#video-ref-list").getByText("<Picture 3>").waitFor();
  assert.match(await page.textContent("#video-ref-pick small"), /6 image slots left/);
  await page.setInputFiles("#video-ref-files", Array.from({ length: 7 }, (_, index) => image(160 + index)));
  await page.locator("#video-ref-error").getByText(/including the character/).waitFor();
  assert.equal(await page.locator(".video-ref-row").count(), 1);
  await page.reload();
  await page.locator("#startup-cover").waitFor({ state: "hidden" });
  await page.click("#inspector-tab-input");
  await page.locator("#video-ref-list").getByText("<Picture 3>").waitFor();
  assert.equal(await page.textContent("#swap-profile-name"), "Robin");
  await page.fill("#prompt", "The person in <Picture 1> and <Picture 2> wears the jacket from <Picture 3>.");
  await shot("video-character");
  const individual = await generate();
  assert.ok(individual.h3_ref_image_0 && individual.h3_ref_image_1 && individual.h3_ref_image_2);
  assert.ok(Object.values(individual).some(node => node.class_type === "MiniMaxH3AddGuide"));
  await mode("t2va");
  assert.equal(await page.isVisible("#swap-character"), false);
  await page.fill("#prompt", "A boat on the water.");
  assert.ok(!(await generate()).h3_ref_image_0);
  await mode("ref2va");
  await page.locator("#swap-profile-name").getByText("Robin").waitFor();
  await page.goto("http://127.0.0.1:" + app.address().port + "/#character-swap");
  await page.locator("#swap-composition:not([inert])").waitFor();
  assert.equal(await page.textContent("#swap-profile-name"), "No character selected");
  await page.click("#swap-profile-pick");
  await page.locator("#swap-picker-grid button").click();
  assert.equal(await page.isVisible("#video-character-remove"), false);
  await page.click("#swap-profile-edit");
  assert.deepEqual(await page.locator("#swap-identity-grid .swap-picture-number").allTextContents(), ["<Picture 2>", "<Picture 3>"]);
  await page.keyboard.press("Escape");
  await page.goto("http://127.0.0.1:" + app.address().port + "/#video-generation");
  await page.locator("#video-character-remove").waitFor();
  await page.click("#inspector-tab-input");
  await page.click("#video-character-remove");
  await page.locator("#video-ref-list").getByText("<Picture 1>").waitFor();
  assert.deepEqual(errors, []);
  console.log("REF2VA character library, mosaic, individual photos, first frame and removal passed.");
} finally {
  await browser?.close();
  app.close();
  mock.server.close();
  await cleanup();
}
