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

test("round133: text overwritten before this tab can read the other tab's write stays recoverable", async (t) => {
  const { page, open } = await fixture(t, { [MAIN]: JSON.stringify({ goal: "起点", deliverable: "保留产出" }) });
  const other = await open();
  await other.evaluate(() => {
    window.addEventListener("storage", (ev) => {
      if (window.blockStorageEvents) ev.stopImmediatePropagation();
    }, true);
  });
  let observed;
  await freezeLocalReads(other);
  try {
    await type(page, "#input-goal", "另一页面写的目标");
    assert.equal((await stored(page)).goal, "另一页面写的目标");
    assert.equal((await stored(other)).goal, "起点", "saving page still reads the old main storage");
    assert.equal(await other.inputValue("#input-goal"), "起点");
    // Record what the save itself reads before it writes the main storage.
    observed = await other.evaluate((main) => {
      const get = Storage.prototype.getItem;
      const reads = [];
      Storage.prototype.getItem = function (k) {
        const value = get.apply(this, arguments);
        if (this === window.localStorage && String(k) === main) reads.push(value === null ? null : JSON.parse(value).goal);
        return value;
      };
      try {
        const el = document.querySelector("#input-goal");
        el.value = "本页面写的目标";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      } finally {
        Storage.prototype.getItem = get;
      }
      return reads;
    }, MAIN);
  } finally {
    await other.evaluate(() => window.thawLocalReads());
  }
  assert.ok(observed.length > 0, "the save read localStorage");
  assert.equal(observed[0], "起点", "expected a save that ran before the other tab's write became visible");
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

// Freeze one page's view of localStorage while retaining its own writes, as Chromium can do
// before another page's storage notification is processed.
async function freezeLocalReads(page) {
  await page.evaluate(() => {
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    const remove = Storage.prototype.removeItem;
    const key = Storage.prototype.key;
    const length = Object.getOwnPropertyDescriptor(Storage.prototype, "length");
    const local = window.localStorage;
    const snapshot = new Map();
    for (let i = 0; i < local.length; i += 1) {
      const k = key.call(local, i);
      snapshot.set(k, get.call(local, k));
    }
    window.blockStorageEvents = true;
    Storage.prototype.getItem = function (k) {
      if (this !== local) return get.apply(this, arguments);
      k = String(k);
      return snapshot.has(k) ? snapshot.get(k) : null;
    };
    Storage.prototype.setItem = function (k, v) {
      const result = set.apply(this, arguments);
      if (this === local) snapshot.set(String(k), String(v));
      return result;
    };
    Storage.prototype.removeItem = function (k) {
      const result = remove.apply(this, arguments);
      if (this === local) snapshot.delete(String(k));
      return result;
    };
    Storage.prototype.key = function (i) {
      if (this !== local) return key.apply(this, arguments);
      const keys = Array.from(snapshot.keys());
      return Number(i) < keys.length ? keys[Number(i)] : null;
    };
    Object.defineProperty(Storage.prototype, "length", {
      ...length,
      get() { return this === local ? snapshot.size : length.get.call(this); }
    });
    window.thawLocalReads = () => {
      Storage.prototype.getItem = get;
      Storage.prototype.setItem = set;
      Storage.prototype.removeItem = remove;
      Storage.prototype.key = key;
      Object.defineProperty(Storage.prototype, "length", length);
      window.blockStorageEvents = false;
    };
  });
}

for (const mode of ["copied sessionStorage", "window.open"]) {
  test("round133: pages opened with " + mode + " keep both texts when saving over unread writes", async (t) => {
    const { context, page, open } = await fixture(t, {
      [MAIN]: JSON.stringify({ goal: "起点", deliverable: "保留产出" })
    });
    await context.addInitScript(() => {
      window.addEventListener("storage", (ev) => {
        if (window.blockStorageEvents) ev.stopImmediatePropagation();
      }, true);
    });
    await page.reload();
    await page.evaluate((frozen) => {
      sessionStorage.setItem("copied-session-marker", frozen);
    }, "已复制");
    await type(page, "#input-goal", "原页面最初的文字");

    let other;
    if (mode === "window.open") {
      const [popup] = await Promise.all([
        context.waitForEvent("page"),
        page.evaluate(() => { window.open(location.href, "_blank"); })
      ]);
      other = popup;
      await other.waitForLoadState();
    } else {
      other = await open();
      const session = await page.evaluate(() => Object.fromEntries(Object.entries(sessionStorage)));
      await other.evaluate((data) => {
        sessionStorage.clear();
        for (const [k, v] of Object.entries(data)) sessionStorage.setItem(k, v);
      }, session);
      await other.reload();
    }
    const pageErrors = [];
    other.on("pageerror", (err) => pageErrors.push(String(err)));
    assert.equal(await other.evaluate(() => sessionStorage.getItem("copied-session-marker")), "已复制",
      "the new page must inherit the original page's sessionStorage");

    const cases = [
      { writer: page, saver: other, selector: "#input-goal", field: "goal", first: "新页面读到旧值前原页面写的目标", second: "新页面随后保存的目标" },
      { writer: other, saver: page, selector: "#input-deliverable", field: "deliverable", first: "新页面写的产出", second: "原页面读到旧值时保存的产出" },
      { writer: other, saver: page, selector: "#input-goal", field: "goal", first: "新页面再次写的目标", second: "原页面再次读到旧值时保存的目标" }
    ];
    for (const c of cases) {
      // Synchronize both documents before each round without dropping stored history.
      await c.writer.reload();
      await c.saver.reload();
      await freezeLocalReads(c.saver);
      try {
        await type(c.writer, c.selector, c.first);
        assert.equal((await stored(c.writer))[c.field], c.first);
        assert.notEqual((await stored(c.saver))[c.field], c.first, "saving page still reads the old main storage");
        const writerKeys = Object.entries(await dump(c.writer))
          .filter(([k, v]) => k.startsWith(HISTORY) && JSON.parse(v).fields[c.field].includes(c.first))
          .map(([k]) => k);
        assert.ok(writerKeys.length > 0, "writer recorded its text");
        await type(c.saver, c.selector, c.second);
      } finally {
        await c.saver.evaluate(() => window.thawLocalReads());
      }
      assert.equal((await stored(c.saver))[c.field], c.second, "later save stays visible");
      const entries = await preservedEntries(c.saver);
      for (const value of [c.first, c.second]) {
        assert.ok(entries.some(([f, v]) => f === c.field && v === value), "missing " + c.field + ": " + value);
      }
    }
    assert.deepEqual(pageErrors, []);

    await page.reload();
    const history = await page.locator("#text-history").textContent();
    assert.match(history, /原页面最初的文字/);
    for (const c of cases) assert.ok(history.includes(c.first), "history still shows " + c.first);

    await confirmClick(page, page.locator("#btn-reset-all"), true);
    const remaining = Object.keys(await dump(page)).filter((k) => k.startsWith(HISTORY) || k.startsWith(CONFLICTS));
    assert.deepEqual(remaining, []);
  });
}
