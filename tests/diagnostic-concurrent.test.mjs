import nodeTest, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const localPlaywright = "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js";
let chromium;
let skipReason = "";
try {
  ({ chromium } = require(fs.existsSync(localPlaywright) ? localPlaywright : "playwright-core"));
} catch (err) {
  if (err.code === "MODULE_NOT_FOUND" && /Cannot find module 'playwright-core'/.test(err.message)) skipReason = "缺少 playwright-core";
  else throw err;
}
if (chromium) {
  const executable = fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : chromium.executablePath();
  if (!fs.existsSync(executable)) skipReason = "未找到 Chrome/Chromium 浏览器";
}
if (skipReason) {
  if (process.env.LNH_STRICT_TESTS === "1") throw new Error(skipReason + "：严格测试模式要求运行全部浏览器测试。");
  console.error(skipReason + "，跳过并发文本冲突测试");
}
const test = (name, fn) => nodeTest(name, skipReason ? { skip: skipReason } : {}, fn);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const MAIN = "learn_not_hoard_v1";
const CONFLICTS = "learn_not_hoard_recovery_conflicts_";

let server, browser, base;
before(async () => {
  if (skipReason) return;
  server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + server.address().port + "/";
  browser = await chromium.launch({
    executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"]
  });
});
after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
});

async function fixture(t, initial = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  t.after(() => context.close());
  const seed = await context.newPage();
  await seed.goto(base);
  await seed.evaluate((data) => {
    localStorage.clear();
    for (const [k, v] of Object.entries(data)) localStorage.setItem(k, v);
  }, initial);
  await seed.close();
  const errors = [];
  const open = async (stale = false) => {
    const page = await context.newPage();
    if (stale) {
      // Simulate a tab that has not yet received another tab's storage notification.
      await page.addInitScript(() => {
        window.addEventListener("storage", (ev) => ev.stopImmediatePropagation(), true);
      });
    }
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(base);
    return page;
  };
  const page = await open();
  t.after(() => assert.deepEqual(errors, []));
  return { context, page, open };
}


const stored = async (page) => JSON.parse(await page.evaluate((k) => localStorage.getItem(k), MAIN));
const check = (page, qid) => page.locator('input[data-qid="' + qid + '"]').click();

test("round135: a stale tab checking a different diagnostic item keeps the other tab's check", async (t) => {
  const { page, open } = await fixture(t);
  const stale = await open(true);
  await check(page, "q1");
  assert.equal((await stored(page)).checkedIds.join(","), "q1");
  await check(stale, "q2");
  assert.equal((await stored(stale)).checkedIds.slice().sort().join(","), "q1,q2");
  assert.equal(await stale.locator('input[data-qid="q1"]').isChecked(), true);
  assert.equal(await stale.locator('input[data-qid="q2"]').isChecked(), true);
});

test("round135: a stale tab unchecking one item does not drop another tab's new check", async (t) => {
  const initial = { [MAIN]: JSON.stringify({ checkedIds: ["q1", "q3"] }) };
  const { page, open } = await fixture(t, initial);
  const stale = await open(true);
  await check(page, "q4");
  await check(stale, "q1");
  assert.equal((await stored(stale)).checkedIds.slice().sort().join(","), "q3,q4");
});
