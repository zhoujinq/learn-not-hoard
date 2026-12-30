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


const B = (name, i = 1) => "learn_not_hoard_recovery_" + name + "_" + i;
const rowFor = (page, label) => page.locator("#storage-recovery .storage-recovery-item")
  .filter({ hasText: label });

async function restoreRow(page, label, accept = true) {
  let message = "";
  const handler = async (dialog) => {
    message = dialog.message();
    if (accept) await dialog.accept(); else await dialog.dismiss();
  };
  page.on("dialog", handler);
  try {
    await rowFor(page, label).locator(".recovery-restore").click({ timeout: 2000 });
  } finally {
    page.off("dialog", handler);
  }
  return message;
}

async function failWrites(page, target) {
  await page.evaluate((key) => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (String(k) === key || (key.endsWith("*") && String(k).startsWith(key.slice(0, -1)))) {
        throw new DOMException("quota", "QuotaExceededError");
      }
      return original.call(this, k, v);
    };
    window.restoreSet = () => { Storage.prototype.setItem = original; };
  }, target);
}

test("restore confirms replacement, keeps current data as a backup, and can undo", async (t) => {
  const partial = JSON.stringify({
    goal: "恢复的目标",
    materials: [{ id: "m1", title: "备份资料", url: "https://example.com/saved" }, null],
    logs: [{ output: "有效日志", prepMinutes: 1, practiceMinutes: 2 }, { output: "" }]
  });
  const current = JSON.stringify({ goal: "当前目标" });
  const { page, open } = await fixture(t, { [MAIN]: current, [B("workbench")]: partial });
  const other = await open();

  const cancelled = await restoreRow(page, "工作台原始数据", false);
  assert.match(cancelled, /恢复的目标/);
  assert.equal(await get(page, MAIN), current);
  assert.equal((await backups(page)).length, 1);

  await restoreRow(page, "工作台原始数据（已备份）");
  const restored = JSON.parse(await get(page, MAIN));
  assert.equal(restored.goal, "恢复的目标");
  assert.equal(restored.materials.length, 1);
  assert.equal(restored.logs.length, 1);
  assert.equal(await page.inputValue("#input-goal"), "恢复的目标");
  assert.deepEqual((await backups(page)).map((b) => b.value).sort(), [partial, current].sort());
  await other.waitForFunction(() => document.querySelector("#input-goal").value === "恢复的目标", null, { timeout: 3000 });

  await page.fill("#input-first-step", "恢复后继续编辑");
  assert.equal(JSON.parse(await get(page, MAIN)).goal, "恢复的目标");
  await restoreRow(page, "当前目标");
  assert.equal(JSON.parse(await get(page, MAIN)).goal, "当前目标");
  await page.reload();
  assert.equal(await page.inputValue("#input-goal"), "当前目标");
});

test("restore loop records and breaker without changing the workbench", async (t) => {
  const saved = JSON.stringify([loop, { ...loop, id: "bad", date: "bad" }]);
  const currentLoops = JSON.stringify({
    version: 2,
    records: [],
    breaker: { mode: "output", thresholdMin: 20, inputSec: 10, outputSec: 20, streakInputSec: 0 }
  });
  const main = JSON.stringify({ goal: "不变的工作台" });
  const withBreaker = JSON.stringify({
    version: 2,
    records: [loop, { ...loop, id: "second" }],
    breaker: { mode: "input", thresholdMin: 5, inputSec: 30, outputSec: 0, status: "running" }
  });
  const { page } = await fixture(t, {
    [MAIN]: main, [LOOPS]: currentLoops, [B("loops")]: saved, [B("loops", 2)]: withBreaker
  }, true);
  await restoreRow(page, "闭环记录 1 条");
  let restored = JSON.parse(await get(page, LOOPS));
  assert.deepEqual(restored.records.map((r) => r.id), ["loop-good"]);
  assert.equal(restored.breaker.thresholdMin, 20);
  assert.equal(await get(page, MAIN), main);
  assert.ok((await backups(page)).some((b) => b.value === currentLoops));

  await page.click("#btn-breaker-start");
  await restoreRow(page, "闭环记录 2 条");
  restored = JSON.parse(await get(page, LOOPS));
  assert.deepEqual(restored.records.map((r) => r.id), ["loop-good", "second"]);
  assert.equal(restored.breaker.thresholdMin, 5);
  assert.equal(restored.breaker.status, "paused");

  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await page.reload();
  assert.deepEqual(JSON.parse(await get(page, LOOPS)).records.map((r) => r.id), ["loop-good", "second"]);
  assert.equal(await page.inputValue("#breaker-threshold"), "5");
});

test("unparseable backups remain downloadable and explain that they cannot be restored", async (t) => {
  const initial = {
    [MAIN]: JSON.stringify({ goal: "当前目标" }),
    [B("workbench", 1)]: "{broken",
    [B("workbench", 2)]: JSON.stringify({ unknown: 1 }),
    [B("loops", 1)]: "null",
    [B("materials", 1)]: JSON.stringify({ materials: [null, { title: "" }] })
  };
  const { page } = await fixture(t, initial, true);
  const rows = page.locator("#storage-recovery .storage-recovery-item");
  assert.equal(await rows.count(), 4);
  for (let i = 0; i < 4; i += 1) {
    assert.match(await rows.nth(i).textContent(), /无法解析出有效数据，只能下载/);
    assert.equal(await rows.nth(i).locator(".recovery-restore").count(), 0);
  }
  const expected = [initial[B("workbench", 1)], initial[B("workbench", 2)], initial[B("loops", 1)], initial[B("materials", 1)]];
  const actual = [];
  for (let i = 0; i < 4; i += 1) actual.push(await downloaded(page, i));
  assert.deepEqual(actual.sort(), expected.sort());
  assert.deepEqual(await dump(page), initial);
});

test("material backups are added back within the limit without overwriting same-named materials", async (t) => {
  const main = {
    goal: "保留当前目标",
    materials: [
      { id: "same", title: "Duplicate", url: "https://example.com/current" },
      { id: "m2", title: "已有资料", url: "" }
    ]
  };
  const overflow = JSON.stringify({
    materials: [
      { id: "x", title: " duplicate ", url: "https://example.com/other" },
      { id: "same", title: "新资料", url: "https://example.com/new" },
      { id: "z", title: "放不下的资料", url: "" }
    ]
  });
  const { page } = await fixture(t, { [MAIN]: JSON.stringify(main), [B("materials")]: overflow }, true);
  const confirmation = await restoreRow(page, "未合并的资料");
  assert.match(confirmation, /同名但链接不同/);
  let stored = JSON.parse(await get(page, MAIN));
  assert.equal(stored.goal, "保留当前目标");
  assert.deepEqual(stored.materials.map((m) => m.title), ["Duplicate", "已有资料", "新资料"]);
  assert.equal(stored.materials[0].url, "https://example.com/current");
  assert.equal(new Set(stored.materials.map((m) => m.id)).size, 3);
  assert.equal(await get(page, B("materials")), overflow);

  const full = await get(page, MAIN);
  page.on("dialog", (d) => d.accept());
  await rowFor(page, "未合并的资料").locator(".recovery-restore").click({ timeout: 2000 });
  assert.equal(await get(page, MAIN), full);
  assert.match(await page.textContent("#storage-recovery"), /3 份资料上限/);

  await page.locator('#material-list [data-remove-mat="m2"]').click();
  stored = JSON.parse(await get(page, MAIN));
  assert.equal(stored.materials.length, 2);
  page.removeAllListeners("dialog");
  await restoreRow(page, "未合并的资料");
  stored = JSON.parse(await get(page, MAIN));
  assert.deepEqual(stored.materials.map((m) => m.title), ["Duplicate", "新资料", "放不下的资料"]);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
});

test("failed restores and stale backups do not overwrite current data", async (t) => {
  const saved = JSON.stringify({ goal: "备份目标" });
  const current = JSON.stringify({ goal: "当前目标" });
  const { page } = await fixture(t, { [MAIN]: current, [B("workbench")]: saved });

  await failWrites(page, "learn_not_hoard_recovery_*");
  await restoreRow(page, "备份目标");
  assert.equal(await get(page, MAIN), current);
  assert.equal(await page.inputValue("#input-goal"), "当前目标");
  await page.evaluate(() => window.restoreSet());

  await failWrites(page, MAIN);
  await restoreRow(page, "备份目标");
  assert.equal(await get(page, MAIN), current);
  assert.equal(await page.inputValue("#input-goal"), "当前目标");
  assert.deepEqual((await backups(page)).map((b) => b.value).sort(), [saved, current].sort());
  await page.evaluate(() => window.restoreSet());

  await set(page, B("workbench"), JSON.stringify({ goal: "其他页面写入的备份" }));
  await restoreRow(page, "备份目标");
  assert.equal(await get(page, MAIN), current);
  assert.match(await page.textContent("#storage-recovery"), /已被其他页面修改或删除/);

  await page.evaluate(() => {
    window.confirm = () => {
      localStorage.setItem("learn_not_hoard_v1", JSON.stringify({ goal: "确认期间的新数据" }));
      return true;
    };
  });
  await rowFor(page, "其他页面写入的备份").locator(".recovery-restore").click({ timeout: 2000 });
  assert.equal(JSON.parse(await get(page, MAIN)).goal, "确认期间的新数据");
  assert.match(await page.textContent("#storage-recovery"), /发生了变化/);
});

test("current damaged data can be restored and unsaved edits are preserved", async (t) => {
  const current = JSON.stringify({ goal: "部分损坏的目标", materials: [null] });
  const { page } = await fixture(t, { [MAIN]: current });
  await restoreRow(page, "工作台原始数据（当前存储）");
  assert.equal(JSON.parse(await get(page, MAIN)).goal, "部分损坏的目标");
  assert.equal(await get(page, B("workbench")), current);

  await set(page, B("workbench", 2), JSON.stringify({ goal: "另一份目标" }));
  await page.reload();
  await failWrites(page, MAIN);
  await page.fill("#input-goal", "尚未保存的目标");
  await page.evaluate(() => window.restoreSet());
  await restoreRow(page, "另一份目标");
  assert.equal(JSON.parse(await get(page, MAIN)).goal, "另一份目标");
  assert.ok((await backups(page)).some((b) => {
    try { return JSON.parse(b.value).goal === "尚未保存的目标"; } catch (_e) { return false; }
  }));
});

test("each backup category stops at ten entries without deleting or overwriting data", async (t) => {
  const initial = {};
  for (const name of ["workbench", "loops", "materials"]) {
    for (let i = 1; i <= 10; i += 1) initial[B(name, i)] = "{old " + name + " " + i;
  }
  initial[MAIN] = "{new damaged workbench";
  initial[LOOPS] = "{new damaged loops";
  const { page } = await fixture(t, initial, true);
  assert.match(await page.textContent("#storage-recovery"), /每类最多保存 10 份/);

  await page.fill("#input-goal", "无法保存");
  await page.click("#btn-breaker-step1");
  assert.equal(await get(page, MAIN), initial[MAIN]);
  assert.equal(await get(page, LOOPS), initial[LOOPS]);
  assert.equal((await backups(page)).length, 30);

  // An identical existing backup can still be reused at the limit.
  const duplicate = initial[B("loops", 1)];
  await set(page, LOOPS, duplicate);
  await page.click("#btn-breaker-step1");
  assert.ok(Array.isArray(JSON.parse(await get(page, LOOPS)).records));
  assert.equal((await backups(page)).length, 30);

  await rowFor(page, "工作台原始数据（已备份）").first().locator(".recovery-delete").click();
  await page.fill("#input-goal", "清理后保存");
  assert.equal(JSON.parse(await get(page, MAIN)).goal, "清理后保存");
  assert.equal((await backups(page)).filter((b) => b.key.includes("_workbench_")).length, 10);
  assert.ok((await backups(page)).some((b) => b.value === initial[MAIN]));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
});

test("full material backups keep existing data and allow retry after cleanup", async (t) => {
  const initial = {
    [MAIN]: JSON.stringify({
      materials: [{ id: "1", title: "一" }, { id: "2", title: "二" }]
    })
  };
  for (let i = 1; i <= 11; i += 1) {
    initial[B("materials", i)] = JSON.stringify({ materials: [{ id: "b" + i, title: "备份资料" + i }] });
  }
  const { page } = await fixture(t, initial);
  assert.equal((await backups(page)).length, 11);
  assert.match(await page.textContent("#storage-recovery"), /未合并的资料 11 份/);

  const other = await page.context().newPage();
  await other.addInitScript(() => {
    window.addEventListener("storage", (ev) => ev.stopImmediatePropagation(), true);
  });
  await other.goto(page.url());

  await addMaterial(page, "第一页", "https://example.com/first");
  const before = await get(other, MAIN);
  await addMaterial(other, "第二页", "https://example.com/second");
  assert.equal((await backups(other)).length, 11);
  assert.match(await other.textContent("#mat-alert"), /写入失败/);
  assert.equal(await get(other, MAIN), before);

  await other.evaluate((k) => localStorage.removeItem(k), B("materials", 1));
  await other.evaluate((k) => localStorage.removeItem(k), B("materials", 2));
  await other.fill("#input-goal", "清理后重试");
  const saved = (await backups(other)).map((b) => JSON.parse(b.value).materials[0].title);
  assert.equal(saved.length, 10);
  assert.ok(saved.includes("第二页"));
});

test("restoration stops when the current data cannot be backed up because of the limit", async (t) => {
  const current = JSON.stringify({ goal: "当前目标" });
  const initial = { [MAIN]: current, [B("workbench", 1)]: JSON.stringify({ goal: "待恢复目标" }) };
  for (let i = 2; i <= 10; i += 1) initial[B("workbench", i)] = "{bad " + i;
  const { page } = await fixture(t, initial);
  await restoreRow(page, "待恢复目标");
  assert.deepEqual(await dump(page), initial);
  assert.match(await page.textContent(".recovery-status"), /已达 10 份上限/);
});

test("default and unified test commands discover all test files", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.scripts.test, "node tests/run-tests.mjs");
  const runner = fs.readFileSync(path.join(root, "tests", "run-tests.mjs"), "utf8");
  assert.match(runner, /readdirSync/);
  assert.match(runner, /\.test\.mjs/);
  assert.match(pkg.scripts["test:all"], /npm test/);
  assert.match(pkg.scripts["test:all"], /test:e2e/);
});
