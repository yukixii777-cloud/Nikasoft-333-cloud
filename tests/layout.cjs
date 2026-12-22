// Run against the local development server. Use the same embedded school week
// even when Pages has already fetched newer data.
const { chromium, webkit } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const snapshot = JSON.parse(fs.readFileSync("index.html", "utf8")
  .split('id="embedded-schedule">')[1].split("</script>")[0]);
const url = process.argv[2] || "http://127.0.0.1:8311/public/";

async function exercise(browser, width) {
  const page = await browser.newPage({
    viewport: { width, height: 896 }, isMobile: width < 768, hasTouch: width < 768,
    reducedMotion: "reduce", serviceWorkers: "block"
  });
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  await page.route("**/data/schedule.json*", route => route.fulfill({ json: snapshot }));
  await page.clock.setFixedTime(new Date("2026-12-01T10:18:00Z"));
  await page.goto(url);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  for (const selector of [
    null, "#desk-scene", ".tab[data-screen=week]", "#planner summary",
    ".tab[data-screen=homework]", ".tab[data-screen=settings]",
    "[data-value=light]", '[data-value="2 группа"]', ".tab[data-screen=home]",
    "[data-home-day=today]"
  ]) {
    if (selector) await page.click(selector, { timeout: 8000 });
    const report = await page.evaluate(() => {
      const collisions = Array.from(document.querySelectorAll(".subject-art")).filter(el => {
        const time = el.parentElement.querySelector(".lesson-time");
        return el.offsetWidth && el.getBoundingClientRect().left < time.getBoundingClientRect().right;
      });
      return [document.documentElement.scrollWidth > innerWidth, collisions.length, document.getAnimations().length];
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(report, [false, 0, 0], width + "px after " + selector);
  }
  assert.equal(await page.locator(".hero .group-row").count(), 1);
  assert.match(await page.locator(".hero .group-row").textContent(), /2 группа/);
  console.log(browser.browserType().name(), width, "OK");
  await page.close();
}

(async () => {
  const browser = process.env.WK ? await webkit.launch() :
    await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  try {
    for (const width of [320, 375, 390, 414, 768, 1024, 1440, 1920]) await exercise(browser, width);
  } finally { await browser.close(); }
})();
