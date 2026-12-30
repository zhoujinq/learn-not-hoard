import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const localPlaywright = "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js";
const { chromium } = require(fs.existsSync(localPlaywright) ? localPlaywright : "playwright-core");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const MAIN = "learn_not_hoard_v1";
const LOOPS = "learn_not_hoard_loops_v2";

let server, browser, base;
before(async () => {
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

async function fixture(t, initial = {}, mobile = false) {
  const context = await browser.newContext({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    acceptDownloads: true
  });
  t.after(() => context.close());
  const seed = await context.newPage();
  await seed.goto(base);
  await seed.evaluate((data) => {
    localStorage.clear();
    for (const [k, v] of Object.entries(data)) localStorage.setItem(k, v);
  }, initial);
  await seed.close();
  const errors = [];
  const open = async () => {
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(base);
    return page;
  };
  const page = await open();
  t.after(() => assert.deepEqual(errors, []));
  return { context, page, open };
}

const dump = (page) => page.evaluate(() => Object.fromEntries(
  Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])
));
const backups = async (page) => Object.entries(await dump(page))
  .filter(([k]) => k.startsWith("learn_not_hoard_recovery_"))
  .map(([key, value]) => ({ key, value }));
const get = (page, key) => page.evaluate((k) => localStorage.getItem(k), key);
const set = (page, key, value) => page.evaluate(([k, v]) => localStorage.setItem(k, v), [key, value]);

async function saveLog(page) {
  await page.fill("#input-log-output", "完成一次独立练习");
  await page.click("#btn-save-log");
}
async function addMaterial(page, title, url = "") {
  await page.fill("#input-mat-title", title);
  await page.fill("#input-mat-url", url);
  await page.click("#btn-add-material");
}
async function downloaded(page, index = 0) {
  const [dl] = await Promise.all([
    page.waitForEvent("download", { timeout: 3000 }),
    page.locator("#storage-recovery .recovery-download").nth(index).click({ timeout: 3000 })
  ]);
  return fs.readFileSync(await dl.path(), "utf8");
}
const loop = {
  id: "loop-good",
  date: "2026-12-21",
  inputMinutes: 5,
  outputMinutes: 10,
  mechanism: "浏览器再次请求时会发送缓存标识，服务器据此判断内容是否改变。",
  counterexample: "如果资源发生变化，服务器会返回新的完整内容而不是缓存响应。",
  exercise: "打开开发者工具刷新页面，对比两次网络请求的响应状态码。"
};

test("damaged workbench data remains downloadable before and after saving and reloading", async (t) => {
  const original = '{"logs":[{"output":"未保存完整的学习记录 <img src=x>"}]';
  const { page } = await fixture(t, { [MAIN]: original }, true);
  assert.equal(await downloaded(page), original);
  await saveLog(page);
  assert.equal(JSON.parse(await get(page, MAIN)).logs.length, 1);
  assert.deepEqual((await backups(page)).map((b) => b.value), [original]);
  await page.fill("#input-goal", "继续学习");
  await page.reload();
  assert.equal(await downloaded(page), original);
  assert.equal((await backups(page)).length, 1);
  assert.equal(await page.locator("#storage-recovery img").count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
});

test("damaged loop data survives automatic timer flushes and sample loading", async (t) => {
  const original = '{"records": [ broken';
  const { page } = await fixture(t, { [LOOPS]: original });
  await page.click("#btn-breaker-start");
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  assert.deepEqual((await backups(page)).map((b) => b.value), [original]);
  const second = '{"records":"wrong type","note":"另一份损坏记录"}';
  await set(page, LOOPS, second);
  await page.click("#btn-load-feynman-sample");
  assert.deepEqual((await backups(page)).map((b) => b.value), [original, second]);
  assert.equal(JSON.parse(await get(page, LOOPS)).records.length, 6);
});

test("partially damaged records preserve the complete original of both stores", async (t) => {
  const main = JSON.stringify({
    goal: "学习数据库",
    logs: [
      { id: "a", output: "有效记录", prepMinutes: 1, practiceMinutes: 2 },
      { id: "b", output: "时间字段损坏但仍需保留的记录", prepMinutes: "未知", practiceMinutes: 2 }
    ]
  });
  const loops = JSON.stringify([loop, { ...loop, id: "bad", date: "未知日期" }]);
  const { page } = await fixture(t, { [MAIN]: main, [LOOPS]: loops });
  await page.fill("#input-goal", "新目标");
  await page.click("#btn-breaker-step1");
  assert.deepEqual((await backups(page)).map((b) => b.value).sort(), [main, loops].sort());
  assert.equal(JSON.parse(await get(page, MAIN)).logs.length, 1);
  assert.equal(JSON.parse(await get(page, LOOPS)).records.length, 1);
});

test("failed backup blocks overwriting either store until a retry preserves the original", async (t) => {
  const main = "{bad workbench";
  const loops = "null";
  const { page } = await fixture(t, { [MAIN]: main, [LOOPS]: loops });
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.failBackup = true;
    Storage.prototype.setItem = function (k, v) {
      if (window.failBackup && String(k).startsWith("learn_not_hoard_recovery_")) {
        throw new DOMException("quota", "QuotaExceededError");
      }
      return original.call(this, k, v);
    };
  });
  await saveLog(page);
  await page.click("#btn-breaker-step1");
  assert.equal(await get(page, MAIN), main);
  assert.equal(await get(page, LOOPS), loops);
  assert.match(await page.textContent("#log-alert"), /写入失败/);
  assert.match(await page.textContent("#storage-recovery", { timeout: 1000 }), /备份失败/);
  await page.click("#btn-load-sample");
  assert.equal(await get(page, MAIN), main);
  assert.equal(await get(page, LOOPS), loops);
  await page.evaluate(() => { window.failBackup = false; });
  await page.fill("#input-goal", "重试保存");
  await page.click("#btn-breaker-step1");
  assert.deepEqual((await backups(page)).map((b) => b.value).sort(), [main, loops].sort());
  assert.equal(JSON.parse(await get(page, MAIN)).goal, "重试保存");
  assert.ok(Array.isArray(JSON.parse(await get(page, LOOPS)).records));
});

test("failed primary write after backup reuses the same backup on retry", async (t) => {
  const original = "{broken";
  const { page } = await fixture(t, { [MAIN]: original });
  await page.evaluate((key) => {
    const originalSet = Storage.prototype.setItem;
    window.failMain = true;
    Storage.prototype.setItem = function (k, v) {
      if (window.failMain && k === key) throw new DOMException("quota", "QuotaExceededError");
      return originalSet.call(this, k, v);
    };
  }, MAIN);
  await page.fill("#input-goal", "第一次");
  assert.equal(await get(page, MAIN), original);
  await page.evaluate(() => { window.failMain = false; });
  await page.fill("#input-goal", "第二次");
  assert.deepEqual((await backups(page)).map((b) => b.value), [original]);
  assert.equal(JSON.parse(await get(page, MAIN)).goal, "第二次");
});

test("data damaged after a tab opened is preserved when that tab saves", async (t) => {
  const { page } = await fixture(t);
  const main = '["unexpected", "workbench"]';
  const loops = '42';
  await set(page, MAIN, main);
  await set(page, LOOPS, loops);
  await page.fill("#input-goal", "稍后修改");
  await page.click("#btn-breaker-step1");
  assert.deepEqual((await backups(page)).map((b) => b.value).sort(), [main, loops].sort());
});

test("an unreadable store is not overwritten by an ordinary save", async (t) => {
  const main = JSON.stringify({ goal: "原有目标" });
  const loops = JSON.stringify({ version: 2, records: [loop] });
  const { page } = await fixture(t, { [MAIN]: main, [LOOPS]: loops });
  await page.evaluate((keys) => {
    const originalGet = Storage.prototype.getItem;
    window.failRead = true;
    Storage.prototype.getItem = function (k) {
      if (this === window.localStorage && window.failRead && keys.includes(k)) {
        throw new DOMException("unavailable", "SecurityError");
      }
      return originalGet.call(this, k);
    };
  }, [MAIN, LOOPS]);
  await page.fill("#input-goal", "临时修改");
  await page.click("#btn-breaker-step1");
  await page.evaluate(() => { window.failRead = false; });
  assert.equal(await get(page, MAIN), main);
  assert.equal(await get(page, LOOPS), loops);
  assert.match(await page.textContent("#mat-alert"), /写入失败/);
});

test("concurrent material additions retain overflow in a downloadable backup", async (t) => {
  const initial = {
    materials: [
      { id: "m1", title: "资料一", url: "" },
      { id: "m2", title: "资料二", url: "" }
    ]
  };
  const { page, open } = await fixture(t, { [MAIN]: JSON.stringify(initial) });
  const other = await open();
  await other.addInitScript(() => {
    // Simulate a tab that has not yet received another tab's storage notification.
    window.addEventListener("storage", (ev) => ev.stopImmediatePropagation(), true);
  });
  await other.reload();
  await addMaterial(page, "第一页资料", "https://example.com/first");
  await addMaterial(other, "第二页资料", "https://example.com/second");
  const stored = JSON.parse(await get(other, MAIN));
  assert.deepEqual(stored.materials.map((m) => m.title), ["资料一", "资料二", "第一页资料"]);
  const saved = await backups(other);
  assert.equal(saved.length, 1);
  assert.equal(JSON.parse(saved[0].value).materials[0].title, "第二页资料");
  assert.equal(JSON.parse(saved[0].value).materials[0].url, "https://example.com/second");
  assert.match(await other.textContent("#mat-alert"), /未能合并/);
  await other.reload();
  assert.equal(await downloaded(other), saved[0].value);
});

test("concurrent materials with the same title and different links preserve both links", async (t) => {
  const { page, open } = await fixture(t);
  const other = await open();
  await other.addInitScript(() => {
    // Simulate a tab that has not yet received another tab's storage notification.
    window.addEventListener("storage", (ev) => ev.stopImmediatePropagation(), true);
  });
  await other.reload();
  await addMaterial(page, "同名资料", "https://example.com/a");
  await other.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (String(k).startsWith("learn_not_hoard_recovery_")) throw new DOMException("quota", "QuotaExceededError");
      return original.call(this, k, v);
    };
    window.restoreSet = () => { Storage.prototype.setItem = original; };
  });
  await addMaterial(other, "同名资料", "https://example.com/b");
  assert.equal(JSON.parse(await get(other, MAIN)).materials[0].url, "https://example.com/a");
  assert.match(await other.textContent("#mat-alert"), /写入失败/);
  await other.evaluate(() => window.restoreSet());
  await other.fill("#input-goal", "重试");
  const saved = await backups(other);
  assert.equal(saved.length, 1);
  assert.equal(JSON.parse(saved[0].value).materials[0].url, "https://example.com/b");
});

test("reset clears recovery backups and an individual backup can be deleted", async (t) => {
  const { page, open } = await fixture(t, { [MAIN]: "{bad", [LOOPS]: "{also bad" });
  await page.fill("#input-goal", "保存");
  await page.click("#btn-breaker-step1");
  assert.equal((await backups(page)).length, 2);
  const other = await open();
  await page.locator("#storage-recovery .recovery-delete").first().click({ timeout: 3000 });
  assert.equal((await backups(page)).length, 1);
  await other.waitForFunction(() => document.querySelectorAll("#storage-recovery .storage-recovery-item").length === 1, null, { timeout: 3000 });
  await page.click("#btn-reset-all");
  assert.deepEqual(await backups(page), []);
  assert.equal(await page.locator("#storage-recovery").isVisible(), false);
});

test("normal and compatible legacy data save without creating recovery backups", async (t) => {
  const main = JSON.stringify({
    goal: "旧目标",
    materials: [{ title: " 旧资料 " }],
    logs: [{ output: "旧日志", prepMinutes: "1", practiceMinutes: "2" }]
  });
  const { page } = await fixture(t, { [MAIN]: main, [LOOPS]: JSON.stringify([loop]) });
  await saveLog(page);
  await page.fill("#input-goal", "新目标");
  await page.click("#btn-breaker-step1");
  assert.deepEqual(await backups(page), []);
  assert.equal(JSON.parse(await get(page, MAIN)).goal, "新目标");
  assert.equal(JSON.parse(await get(page, LOOPS)).records.length, 1);
  await page.click("#btn-reset-all");
  assert.equal(await get(page, LOOPS), null);
});
