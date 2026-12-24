import { chromium } from "playwright";
import { build } from "../server.js";
import { once } from "node:events";
import assert from "node:assert/strict";
import gifenc from "gifenc";
import { PNG } from "pngjs";
import { writeFileSync } from "node:fs";
const app = build({ MODE: "demo" });
app.listen(8788, "127.0.0.1");
await once(app, "listening");
const browser = await chromium.launch({
  channel: process.platform === "win32" ? "msedge" : undefined,
});
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const gif = gifenc.GIFEncoder();
  async function frame() {
    const { data, width, height } = PNG.sync.read(await page.screenshot());
    const palette = gifenc.quantize(data, 128);
    gif.writeFrame(gifenc.applyPalette(data, palette), width, height, {
      palette,
      delay: 1250,
    });
  }
  await page.goto("http://127.0.0.1:8788");
  await page.waitForSelector("details");
  assert.equal(await page.locator("details").count(), 3);
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  await frame();
  await page.locator("summary").first().click();
  await page.waitForSelector("details[open]");
  await frame();
  await page.getByText("Theme", { exact: true }).click();
  await frame();
  await page.getByText("Settings", { exact: true }).click();
  assert.equal(await page.getByText("Server actions").count(), 0);
  await page.getByText("Fleet", { exact: true }).click();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.reload();
  await page.waitForSelector("details");
  assert.match(await page.locator("#status").textContent(), /Offline/);
  assert.deepEqual(errors, []);
  gif.finish();
  if (process.argv.includes("--record"))
    writeFileSync("docs/demo.gif", gif.bytes());
  console.log(
    "Mobile layout, details, theme, demo restrictions and offline reload passed",
  );
} finally {
  await browser.close();
  app.closeAllConnections();
  app.close();
}
