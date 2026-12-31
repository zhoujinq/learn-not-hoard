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

const dump = (page) => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])));
const conflictBackups = async (page) => Object.entries(await dump(page))
  .filter(([k]) => k.startsWith(CONFLICTS))
  .map(([key, value]) => ({ key, value }));
const conflictEntries = async (page) => (await conflictBackups(page)).flatMap((b) => JSON.parse(b.value).conflicts);
const HISTORY = "learn_not_hoard_text_history_";
// Texts saved by any tab, from conflict backups and from each tab's own save history.
const preservedEntries = async (page) => {
  const all = await dump(page);
  const out = (await conflictEntries(page)).map((e) => [e.field, e.value]);
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith(HISTORY)) continue;
    const fields = JSON.parse(v).fields;
    for (const [field, list] of Object.entries(fields)) for (const value of list) out.push([field, value]);
  }
  return out;
};
const stored = async (page) => JSON.parse(await page.evaluate((k) => localStorage.getItem(k), MAIN));
const type = (page, selector, value) => page.evaluate(([s, v]) => {
  const el = document.querySelector(s);
  el.value = v;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}, [selector, value]);

async function confirmClick(page, locator, accept = true) {
  let message = "";
  const handler = async (dialog) => {
    message = dialog.message();
    if (accept) await dialog.accept(); else await dialog.dismiss();
  };
  page.on("dialog", handler);
  try {
    await locator.click({ timeout: 2000 });
  } finally {
    page.off("dialog", handler);
  }
  return message;
}

test("round133: a stale tab saving the same text field keeps the other tab's text in a backup", async (t) => {
  const { page, open } = await fixture(t, { [MAIN]: JSON.stringify({ goal: "起点", firstStep: "原第一步" }) });
  const stale = await open(true);
  await type(page, "#input-goal", "另一页面写的目标");
  assert.equal(await stale.inputValue("#input-goal"), "起点");
  await type(stale, "#input-goal", "本页面写的目标");
  const now = await stored(stale);
  assert.equal(now.goal, "本页面写的目标", "later save stays visible");
  assert.equal(now.firstStep, "原第一步");
  const entries = await conflictEntries(stale);
  assert.deepEqual(entries.map((e) => [e.field, e.value]), [["goal", "另一页面写的目标"]]);
  await stale.reload();
  const panel = await stale.textContent("#storage-recovery", { timeout: 2000 });
  assert.match(panel, /另一页面写的目标/);
});

test("round133: concurrent edits to different text fields merge without a conflict backup", async (t) => {
  const { page, open } = await fixture(t, { [MAIN]: JSON.stringify({ goal: "起点" }) });
  const stale = await open(true);
  await type(page, "#input-goal", "另一页面写的目标");
  await type(stale, "#input-first-step", "本页面的第一步");
  const now = await stored(stale);
  assert.equal(now.goal, "另一页面写的目标");
  assert.equal(now.firstStep, "本页面的第一步");
  assert.equal((await conflictBackups(stale)).length, 0);
});

test("round133: editing a field after seeing the other tab's text is an intentional replacement", async (t) => {
  const { page, open } = await fixture(t);
  const other = await open();
  await type(page, "#input-deliverable", "第一页的产出");
  await other.waitForFunction(() => document.querySelector("#input-deliverable").value === "第一页的产出", null, { timeout: 3000 });
  await type(other, "#input-deliverable", "第二页改写的产出");
  assert.equal((await stored(other)).deliverable, "第二页改写的产出");
  assert.equal((await conflictBackups(other)).length, 0);
});

test("round133: repeated concurrent edits collect every overwritten text without filling backup slots", async (t) => {
  // Both tabs miss each other's storage notifications while they keep typing.
  const { open } = await fixture(t, { [MAIN]: JSON.stringify({ goal: "起点" }) });
  const page = await open(true);
  const stale = await open(true);
  for (let i = 1; i <= 12; i += 1) {
    await type(page, "#input-goal", "另一页面第 " + i + " 版");
    await type(stale, "#input-goal", "本页面第 " + i + " 版");
  }
  assert.equal((await stored(stale)).goal, "本页面第 12 版");
  const saved = await conflictBackups(stale);
  assert.ok(saved.length <= 1, "conflict backups stay in one slot");
  const entries = await preservedEntries(stale);
  const values = entries.map((e) => e[1]);
  for (let i = 1; i <= 12; i += 1) {
    assert.ok(values.includes("另一页面第 " + i + " 版"), "missing version " + i);
    assert.ok(values.includes("本页面第 " + i + " 版"), "missing local version " + i);
  }
  // The stale tab keeps saving normally afterwards.
  await type(stale, "#input-first-step", "继续编辑");
  assert.equal((await stored(stale)).firstStep, "继续编辑");
});

test("round133: when the overwritten text cannot be backed up, the stored text is not replaced", async (t) => {
  const { page, open } = await fixture(t, { [MAIN]: JSON.stringify({ goal: "起点" }) });
  const stale = await open(true);
  await type(page, "#input-goal", "另一页面写的目标");
  await stale.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.restoreSet = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function (k, v) {
      if (String(k).startsWith("learn_not_hoard_recovery_")) throw new DOMException("quota", "QuotaExceededError");
      return original.call(this, k, v);
    };
  });
  await type(stale, "#input-goal", "本页面写的目标");
  assert.equal((await stored(stale)).goal, "另一页面写的目标");
  assert.match(await stale.textContent("#mat-alert"), /未保存|写入失败/);
  await stale.evaluate(() => window.restoreSet());
  await type(stale, "#input-goal", "本页面重试的目标");
  assert.equal((await stored(stale)).goal, "本页面重试的目标");
  assert.deepEqual((await conflictEntries(stale)).map((e) => e.value), ["另一页面写的目标"]);
});

test("round133: putting a conflicting text back keeps the text it replaces", async (t) => {
  const { page, open } = await fixture(t, { [MAIN]: JSON.stringify({ goal: "起点", deliverable: "保留产出" }) });
  const stale = await open(true);
  await type(page, "#input-goal", "另一页面写的目标");
  await type(stale, "#input-goal", "本页面写的目标");
  const other = await open();
  const button = stale.locator("#storage-recovery .recovery-conflict-restore").first();
  const cancelled = await confirmClick(stale, button, false);
  assert.match(cancelled, /另一页面写的目标/);
  assert.equal((await stored(stale)).goal, "本页面写的目标");

  await confirmClick(stale, button, true);
  const now = await stored(stale);
  assert.equal(now.goal, "另一页面写的目标");
  assert.equal(now.deliverable, "保留产出");
  assert.equal(await stale.inputValue("#input-goal"), "另一页面写的目标");
  const values = (await conflictEntries(stale)).map((e) => [e.field, e.value]);
  assert.ok(values.some(([f, v]) => f === "goal" && v === "本页面写的目标"), "replaced text stays recoverable");
  await other.waitForFunction(() => document.querySelector("#input-goal").value === "另一页面写的目标", null, { timeout: 3000 });
  await stale.reload();
  assert.equal(await stale.inputValue("#input-goal"), "另一页面写的目标");
});

test("round133: clearing all local data also removes conflict backups", async (t) => {
  const { page, open } = await fixture(t, { [MAIN]: JSON.stringify({ goal: "起点" }) });
  const stale = await open(true);
  await type(page, "#input-goal", "另一页面写的目标");
  await type(stale, "#input-goal", "本页面写的目标");
  assert.equal((await conflictBackups(stale)).length, 1);
  await confirmClick(stale, stale.locator("#btn-reset-all"), true);
  assert.equal((await conflictBackups(stale)).length, 0);
});

async function queuedType(page, selector, value) {
  return page.evaluate(([sel, v]) => new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      const el = document.querySelector(sel);
      const before = el.value;
      el.value = v;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      resolve(before);
    };
    ch.port2.postMessage(0);
  }), [selector, value]);
}

async function staleOverwrite(page, other, selector, otherValue, ownValue) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const pending = queuedType(other, selector, ownValue);
    await type(page, selector, otherValue);
    const before = await pending;
    await other.waitForTimeout(30);
    // The queued save must run after the other tab wrote, while still showing the older text.
    if (before !== otherValue && (await stored(other)).goal === ownValue) return true;
    await other.waitForTimeout(50);
  }
  return false;
}

test("round133: text overwritten before this tab can read the other tab's write stays recoverable", async (t) => {
  const { page, open } = await fixture(t, { [MAIN]: JSON.stringify({ goal: "起点", deliverable: "保留产出" }) });
  const other = await open();
  const stale = await staleOverwrite(page, other, "#input-goal", "另一页面写的目标", "本页面写的目标");
  assert.ok(stale, "expected a save that ran before the other tab's write became visible");
  assert.equal((await stored(other)).goal, "本页面写的目标");
  const entries = await preservedEntries(other);
  assert.ok(entries.some(([f, v]) => f === "goal" && v === "另一页面写的目标"), "overwritten text is preserved");
  await other.reload();
  const button = other.locator("#text-history .history-restore, #storage-recovery .recovery-conflict-restore");
  const labels = await other.locator("#text-history").textContent({ timeout: 2000 }).catch(() => "");
  const panel = await other.locator("#storage-recovery").textContent().catch(() => "");
  assert.ok((labels + panel).includes("另一页面写的目标"), "preserved text is shown");
  const target = other.locator("#text-history .text-history-item", { hasText: "另一页面写的目标" }).locator(".history-restore");
  if (await target.count()) {
    await confirmClick(other, target.first(), true);
  } else {
    await confirmClick(other, other.locator("#storage-recovery .storage-recovery-item", { hasText: "另一页面写的目标" }).locator(".recovery-conflict-restore").first(), true);
  }
  const now = await stored(other);
  assert.equal(now.goal, "另一页面写的目标");
  assert.equal(now.deliverable, "保留产出");
  void button;
});

test("round133: ordinary edits in one tab do not create recovery backups", async (t) => {
  const { page } = await fixture(t);
  await type(page, "#input-goal", "第一次");
  await type(page, "#input-goal", "第二次");
  await type(page, "#input-deliverable", "产出");
  assert.equal((await conflictBackups(page)).length, 0);
  assert.equal(await page.locator("#storage-recovery.show").count(), 0);
});
