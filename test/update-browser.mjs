import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { updateFixture } from "./update-fixture.mjs";

const { chromium } = createRequire(import.meta.url)(process.env.STUDIO_PLAYWRIGHT || "playwright");
const fixture = await updateFixture();
let browser;
try {
  browser = await chromium.launch({ channel: process.env.STUDIO_BROWSER_CHANNEL || "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(fixture.origin);
  const dialog = page.locator("#update-dialog");
  const button = name => dialog.getByRole("button", { name, exact: true });
  const open = async () => page.locator("#github-link[data-update]").click();
  await open();
  await button("Update now").waitFor();
  assert.match(await dialog.innerText(), /#42/);
  assert.equal(await dialog.getByText("GitHub ↗").getAttribute("href"), "/github");
  if (process.env.UPDATE_SCREENSHOT) {
    await page.waitForTimeout(400);
    await dialog.screenshot({ path: process.env.UPDATE_SCREENSHOT });
  }
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#github-link:focus").count(), 1);
  await page.route("**/api/update?details", async route => {
    const data = await (await route.fetch()).json();
    data.latest.notes = "* Render <img src=x> safely\n".repeat(50);
    await route.fulfill({ json: data });
  }, { times: 1 });
  await page.setViewportSize({ width: 360, height: 600 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open();
  await dialog.getByText("Render <img src=x> safely").first().waitFor();
  assert.equal(await dialog.locator("#update-changes img").count(), 0);
  assert.ok(await dialog.locator("#update-changes").evaluate(el => el.scrollHeight > el.clientHeight));
  assert.ok(await dialog.evaluate(el => el.scrollHeight <= el.clientHeight && el.getAnimations({ subtree: true }).length === 0));
  await button("Close").click();
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open();
  await button("Update now").click();
  await button("Restart now").waitFor();
  if (process.env.UPDATE_SCREENSHOT) {
    await page.waitForTimeout(400);
    await dialog.screenshot({ path: process.env.UPDATE_SCREENSHOT.replace(".png", "-restart.png") });
  }
  await button("Later").click();
  await page.reload();
  await open();
  await button("Restart now").waitFor();
  await page.setViewportSize({ width: 360, height: 600 });
  assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  let request;
  await page.route("**/api/restart", route => {
    request = route.request().postDataJSON();
    return route.fulfill({ status: 409, json: { error: "Wait for the queue." } });
  });
  await button("Restart now").click();
  await button("Retry restart").waitFor();
  assert.deepEqual(request, { idleOnly: true });
  assert.match(await dialog.innerText(), /Wait for the queue/);
  await page.unroute("**/api/restart");
  await page.setViewportSize({ width: 1366, height: 900 });
  await Promise.all([fixture.restart(), button("Retry restart").click(), page.waitForEvent("load")]);
  await page.locator("#app-version", { hasText: fixture.version }).waitFor();
  await page.locator("#github-link").click();
  await dialog.getByText("You’re up to date.").waitFor();
  assert.deepEqual(errors, []);
  console.log("Update dialog, release notes, installation, deferred restart and queue protection passed.");
} finally {
  await browser?.close();
  await fixture.cleanup();
}
