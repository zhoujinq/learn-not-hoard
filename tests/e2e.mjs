import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const playwrightCorePath = "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js";
const { chromium } = require(fs.existsSync(playwrightCorePath) ? playwrightCorePath : "playwright-core");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const htmlContent = fs.readFileSync(path.join(rootDir, "index.html"), "utf8");

const server = http.createServer((req, res) => {
  const url = (req.url || "").split("?")[0];
  if (url === "/" || url === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(htmlContent);
    return;
  }
  res.writeHead(404);
  res.end("Not Found");
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const baseUrl = "http://127.0.0.1:" + port + "/";

const VIEWPORTS = [
  { name: "desktop", viewport: { width: 1280, height: 900 } },
  { name: "mobile", viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
];

const GOOD = {
  mechanism: "LEFT JOIN 保留左表全部行，右表没有匹配时补 NULL；把右表条件写进 WHERE 会删掉这些 NULL 行。",
  counterexample: "反例：想保留没有订单的用户时，把订单状态写在 WHERE 里，结果退化成 INNER JOIN。",
  exercise: "手写 3 条 LEFT JOIN 查询，分别把右表条件放在 ON 和 WHERE，对比返回行数。"
};

function localKey(d = new Date()) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

async function runViewport(browser, vp) {
  const consoleErrors = [];
  const pageErrors = [];
  const badResponses = [];
  const externalRequests = [];
  const dialogs = [];

  const context = await browser.newContext({ ...vp, viewport: vp.viewport, acceptDownloads: true });
  const page = await context.newPage();
  page.on("console", (msg) => { if (msg.type() === "error") consoleErrors.push(msg.text()); });
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("dialog", (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  page.on("response", (res) => { if (res.status() >= 400) badResponses.push(res.status() + " " + res.url()); });
  page.on("request", (req) => {
    const url = req.url();
    if (!url.startsWith(baseUrl) && !url.startsWith("data:") && !url.startsWith("blob:")) externalRequests.push(url);
  });
  page.on("requestfailed", (req) => badResponses.push("FAILED " + req.url()));

  const txt = async (sel) => (await page.textContent(sel)).trim();
  const phase = () => page.getAttribute("#breaker-panel", "data-phase");

  try {
    await page.goto(baseUrl, { waitUntil: "networkidle" });

    // ---------- v0.1 regression: Module A ----------
    assert.match(await txt("#summary-diag-pill"), /绿灯/);
    await page.click('input[data-qid="q1"]');
    await page.click('input[data-qid="q2"]');
    assert.match(await txt("#summary-diag-pill"), /黄灯/);
    await page.click('input[data-qid="q3"]');
    await page.click('input[data-qid="q4"]');
    assert.match(await txt("#summary-diag-pill"), /红灯/);
    await page.click("#btn-clear-diag");
    await page.click('input[data-qid="q2"]');
    await page.click('input[data-qid="q5"]');
    assert.match(await txt("#summary-diag-pill"), /黄灯/);

    // ---------- v0.1 regression: Module B ----------
    await page.fill("#input-deliverable", "15 分钟内跑通 3 条 SQLite LEFT JOIN 查询");
    await page.fill("#input-goal", "掌握 SQL JOIN");
    await page.fill("#input-first-step", "不看文档先手写第 1 条查询");
    await page.fill("#input-mat-title", "恶意链接测试");
    await page.fill("#input-mat-url", "javascript:alert(1)");
    await page.click("#btn-add-material");
    assert.match(await txt("#mat-alert"), /不安全/);
    for (const [title, url] of [
      ['<img src=x onerror="window.__xss=1"> 官方文档', "https://www.sqlite.org/lang_select.html"],
      ["本地样本 CSV", ""],
      ["5 道真题练习", "https://example.com/practice"]
    ]) {
      await page.fill("#input-mat-title", title);
      await page.fill("#input-mat-url", url);
      await page.click("#btn-add-material");
    }
    assert.equal(await txt("#summary-mat-count"), "3 / 3");
    await page.fill("#input-mat-title", "第 4 份书单");
    await page.click("#btn-add-material");
    assert.match(await txt("#mat-alert"), /硬门禁拦截/);
    await page.click("#material-list button[data-remove-mat]");
    await page.fill("#input-mat-title", "替换后的精准章节");
    await page.click("#btn-add-material");
    assert.equal(await txt("#summary-mat-count"), "3 / 3");

    // ---------- v0.1 regression: Module C ----------
    await page.click("#mode-prep");
    assert.equal(await txt("#timer-display"), "10:00");
    await page.click("#mode-practice");
    await page.click("#btn-timer-start");
    await page.waitForTimeout(1200);
    assert.notEqual(await txt("#timer-display"), "25:00");
    await page.click("#btn-timer-pause");
    await page.click("#btn-timer-reset");
    assert.equal(await txt("#timer-display"), "25:00");
    await page.fill("#input-log-output", "   ");
    await page.click("#btn-save-log");
    assert.match(await txt("#log-alert"), /硬门禁拦截/);
    await page.fill("#input-prep-min", "5");
    await page.fill("#input-practice-min", "25");
    await page.fill("#input-log-output", "跑通 3 条 LEFT JOIN 查询并验证 NULL 行为");
    await page.fill("#input-log-blocker", "多表聚合重复计数");
    await page.click("#btn-save-log");
    assert.equal(await txt("#summary-ratio"), "83.3%");
    await page.click("#btn-copy-md");
    assert.match(await txt("#md-preview-code"), /累计真实学习占比：83.3%/);

    // ---------- v0.2 Module D: dual-state breaker ----------
    assert.equal(await page.inputValue("#breaker-threshold"), "15");
    assert.equal(await page.getAttribute("#breaker-panel", "data-mode"), "input");
    assert.equal(await txt("#breaker-clock"), "0:00");

    // real ticking in input mode
    await page.click("#btn-breaker-start");
    await page.waitForTimeout(1300);
    await page.click("#btn-breaker-pause");
    assert.notEqual(await txt("#breaker-clock"), "0:00", "breaker clock should advance while running");
    await page.click("#btn-breaker-reset");
    assert.equal(await txt("#breaker-clock"), "0:00");

    // dual-state switch
    await page.click("#breaker-mode-output");
    assert.equal(await page.getAttribute("#breaker-panel", "data-mode"), "output");
    assert.equal(await page.getAttribute("#breaker-mode-output", "aria-selected"), "true");
    await page.click("#breaker-mode-input");
    assert.equal(await page.getAttribute("#breaker-panel", "data-mode"), "input");

    // simulated steps towards the 15 min threshold
    for (let i = 0; i < 14; i++) await page.click("#btn-breaker-step1");
    assert.equal(await txt("#breaker-clock"), "14:00");
    assert.equal(await phase(), "warning");
    assert.equal(await page.isVisible("#breaker-alert"), false);
    await page.click("#btn-breaker-step1");
    assert.equal(await txt("#breaker-clock"), "15:00");
    assert.equal(await phase(), "tripped", "15 min continuous input with zero output must trip");
    assert.equal(await page.isVisible("#breaker-alert"), true);
    assert.match(await txt("#breaker-alert"), /熔断触发/);
    assert.match(await txt("#breaker-pill"), /已熔断/);
    assert.equal(await txt("#breaker-ratio"), "∞");
    assert.equal(await txt("#breaker-output-share"), "0%");
    assert.equal(await page.evaluate(() => document.getElementById("breaker-panel").classList.contains("tripped")), true);

    // one-click switch to output: still awaiting output until output actually happens
    await page.click("#btn-breaker-to-output");
    assert.equal(await page.getAttribute("#breaker-panel", "data-mode"), "output");
    assert.equal(await phase(), "awaiting_output");
    await page.click("#btn-breaker-step1");
    assert.equal(await phase(), "ok", "output clears the breaker");
    assert.equal(await page.isVisible("#breaker-alert"), false);
    assert.equal(await txt("#breaker-output-total"), "1:00");
    assert.equal(await txt("#breaker-ratio"), "15.00 : 1");

    // custom threshold 5 + demo button
    await page.click("#btn-breaker-reset");
    await page.selectOption("#breaker-threshold", "5");
    await page.click("#btn-breaker-step1");
    await page.click("#btn-breaker-step1");
    await page.click("#btn-breaker-step1");
    await page.click("#btn-breaker-step1");
    assert.notEqual(await phase(), "tripped");
    await page.click("#btn-breaker-demo");
    assert.equal(await phase(), "tripped", "demo button drives input to the threshold and trips");
    assert.equal(await txt("#breaker-clock"), "5:00");
    await page.click("#btn-breaker-to-output");
    await page.click("#btn-breaker-step5");
    assert.equal(await phase(), "ok");

    // carry session minutes into the Feynman card
    await page.fill("#breaker-topic", "SQL LEFT JOIN 边界");
    await page.click("#btn-breaker-to-feynman");
    assert.equal(await page.inputValue("#feynman-input-min"), "5");
    assert.equal(await page.inputValue("#feynman-output-min"), "5");
    assert.equal(await page.inputValue("#feynman-topic"), "SQL LEFT JOIN 边界");
    assert.equal(await page.inputValue("#feynman-date"), localKey());

    // breaker state survives reload (paused)
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.inputValue("#breaker-threshold"), "5");
    assert.equal(await txt("#breaker-input-total"), "5:00");
    assert.equal(await txt("#breaker-output-total"), "5:00");

    // ---------- v0.2 Module E: Feynman card ----------
    assert.equal(await page.locator("#week-chart svg[data-chart='weekly-io']").count(), 1, "SVG chart renders even when empty");
    await page.fill("#feynman-mechanism", "懂了");
    await page.fill("#feynman-counterexample", GOOD.counterexample);
    await page.fill("#feynman-exercise", "");
    assert.match(await txt("#feynman-score-pill"), /1 \/ 3/);
    assert.match(await txt("#feynman-fb-mechanism"), /敷衍/);
    await page.click("#btn-save-feynman");
    assert.match(await txt("#feynman-alert"), /硬门禁拦截/);
    assert.equal(await page.locator("#feynman-record-list .feynman-record").count(), 0);

    await page.fill("#feynman-mechanism", GOOD.mechanism);
    await page.fill("#feynman-exercise", "太短");
    assert.match(await txt("#feynman-fb-exercise"), /过短/);
    await page.click("#btn-save-feynman");
    assert.match(await txt("#feynman-alert"), /硬门禁拦截/);

    // XSS payload as a valid-length mechanism must render as text
    const xss = '<img src=x onerror="window.__xss2=1"> 这是一段足够长的机制说明文字用于通过长度校验';
    await page.fill("#feynman-exercise", GOOD.exercise);
    await page.fill("#feynman-mechanism", xss);
    await page.fill("#feynman-output-min", "0");
    assert.match(await txt("#feynman-score-pill"), /3 \/ 3/);
    await page.click("#btn-save-feynman");
    assert.match(await txt("#feynman-alert"), /输出分钟数为 0/);

    await page.fill("#feynman-input-min", "5");
    await page.fill("#feynman-output-min", "10");
    await page.click("#btn-save-feynman");
    assert.match(await txt("#feynman-alert"), /已记录 1 次有效学习闭环/);
    assert.equal(await page.locator("#feynman-record-list .feynman-record").count(), 1);
    assert.equal(await page.evaluate(() => window.__xss2), undefined);
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.ok((await txt("#feynman-record-list")).includes("<img src=x"), "payload shown as escaped text");
    assert.equal(await page.locator("#feynman-record-list img").count(), 0);

    // valid record for today
    await page.fill("#feynman-mechanism", GOOD.mechanism);
    await page.fill("#feynman-counterexample", GOOD.counterexample);
    await page.fill("#feynman-exercise", GOOD.exercise);
    await page.fill("#feynman-input-min", "10");
    await page.fill("#feynman-output-min", "30");
    await page.click("#btn-save-feynman");
    assert.equal(await page.locator("#feynman-record-list .feynman-record").count(), 2);

    // ---------- v0.2 Module F: sample records, SVG chart, weekly export ----------
    await page.click("#btn-load-feynman-sample");
    assert.equal(await page.locator("#feynman-record-list .feynman-record").count(), 6);
    assert.equal(await page.locator("#week-chart svg g[data-day]").count(), 7);
    assert.equal(await page.locator("#week-chart svg rect.bar-input").count(), 7);
    assert.equal(await page.locator("#week-chart svg rect.bar-output").count(), 7);
    assert.equal(await txt("#week-loops"), "6 次");
    assert.equal(await txt("#week-output-share"), "62.3%");
    assert.equal(await txt("#week-minutes"), "81 / 134");
    assert.match(await txt("#week-share-label"), /达标/);
    const todayGroup = page.locator("#week-chart svg g[data-day='" + localKey() + "']");
    assert.equal(await todayGroup.getAttribute("data-loops"), "1");

    await page.click("#btn-copy-week-md");
    const weekMd = await txt("#week-md-preview-code");
    assert.match(weekMd, /近 7 天输入 vs 输出周复盘/);
    assert.match(weekMd, /7 天总输出占比：62.3%/);
    assert.match(weekMd, /① 核心机制：/);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.click("#btn-download-week-md")
    ]);
    assert.match(download.suggestedFilename(), /^learn-not-hoard-weekly-\d{4}-\d{2}-\d{2}\.md$/);
    const dlPath = await download.path();
    assert.match(fs.readFileSync(dlPath, "utf8"), /7 天总输出占比：62.3%/);

    // ---------- persistence across reload ----------
    await page.reload({ waitUntil: "networkidle" });
    assert.match(await txt("#summary-diag-pill"), /黄灯/);
    assert.equal(await txt("#summary-mat-count"), "3 / 3");
    assert.equal(await txt("#summary-ratio"), "83.3%");
    assert.equal(await page.inputValue("#input-deliverable"), "15 分钟内跑通 3 条 SQLite LEFT JOIN 查询");
    assert.equal(await page.locator("#feynman-record-list .feynman-record").count(), 6);
    assert.equal(await txt("#week-output-share"), "62.3%");
    assert.equal(await txt("#breaker-input-total"), "5:00");

    // ---------- corrupted storage fallback ----------
    await page.evaluate(() => localStorage.setItem("learn_not_hoard_loops_v2", "{corrupt json!!"));
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.locator("#feynman-record-list .feynman-record").count(), 0);
    assert.match(await txt("#feynman-alert"), /损坏/);
    assert.equal(await txt("#week-loops"), "0 次");

    // ---------- reset all ----------
    await page.click("#btn-load-sample");
    assert.equal(await page.locator("#feynman-record-list .feynman-record").count(), 6);
    await page.click("#btn-reset-all");
    assert.equal(await page.locator("#feynman-record-list .feynman-record").count(), 0);
    assert.equal(await txt("#summary-mat-count"), "0 / 3");
    assert.equal(await page.evaluate(() => localStorage.getItem("learn_not_hoard_loops_v2")), null);

    // ---------- v0.2.1 paired links to learn-by-using-quests ----------
    const topLink = page.locator("header #pair-link-top");
    assert.equal(await topLink.isVisible(), true, vp.name + ": header paired link visible");
    assert.equal(await topLink.getAttribute("href"), "https://zhoujinq.github.io/learn-by-using-quests/");
    assert.match(await topLink.innerText(), /管住只囤不练留在本页；要生成必须用到知识点、做错有真实后果的情境任务 → 用以促学工作台/);
    assert.equal(await page.locator("footer #pair-link-bottom a").nth(0).getAttribute("href"), "https://zhoujinq.github.io/learn-by-using-quests/");
    assert.equal(await page.locator("footer #pair-link-bottom a").nth(1).getAttribute("href"), "https://github.com/zhoujinq/learn-by-using-quests");
    assert.equal(await page.locator("footer #pair-link-bottom").isVisible(), true, vp.name + ": footer paired link visible");

    // ---------- hardening regression ----------
    await page.evaluate((good) => {
      localStorage.setItem("learn_not_hoard_v1", JSON.stringify({
        materials: [{ id: "dup", title: "资料甲" }, { id: "dup", title: "资料乙" }],
        logs: [
          { id: "L", output: "记录一", prepMinutes: 1, practiceMinutes: 2, createdAt: "2026-12-22T05:00:00Z" },
          { id: "L", output: "记录二", prepMinutes: 1, practiceMinutes: 2, createdAt: "2026-12-22T06:00:00Z" },
          { id: "bad", output: "布尔耗时", prepMinutes: true, practiceMinutes: 2 }
        ]
      }));
      localStorage.setItem("learn_not_hoard_loops_v2", JSON.stringify({ records: [1, 2].map((i) => ({ ...good, id: "R", date: "2026-12-2" + i, inputMinutes: 1, outputMinutes: 5 })) }));
    }, GOOD);
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.locator("#material-list li.material-item").count(), 2);
    assert.equal(await page.locator("#log-list .log-item").count(), 2, "boolean minutes log must be dropped");
    assert.equal(await page.locator(".feynman-record").count(), 2);
    await page.locator("#material-list button[data-remove-mat]").first().click();
    assert.equal(await page.locator("#material-list li.material-item").count(), 1, "duplicate material ids: removing one keeps the other");
    assert.equal(await page.evaluate(() => document.activeElement.matches("#material-list button, #input-mat-title")), true, "focus stays in module B after removal");
    await page.locator("#log-list button[data-remove-log]").first().click();
    assert.equal(await page.locator("#log-list .log-item").count(), 1, "duplicate log ids: removing one keeps the other");
    await page.locator(".feynman-record button[data-remove-loop]").first().click();
    assert.equal(await page.locator(".feynman-record").count(), 1, "duplicate loop ids: removing one keeps the other");

    // keyboard: checkbox toggle keeps focus; arrow keys move between mode tabs
    await page.focus('input[data-qid="q3"]');
    await page.keyboard.press("Space");
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute("data-qid")), "q3", "focus remains on toggled checkbox");
    assert.equal(await page.isChecked('input[data-qid="q3"]'), true);
    await page.focus("#mode-practice");
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.evaluate(() => document.activeElement.id), "mode-prep");
    assert.equal(await txt("#timer-display"), "10:00");
    await page.keyboard.press("ArrowLeft");
    assert.equal(await page.evaluate(() => document.activeElement.id), "mode-practice");
    await page.focus("#breaker-mode-input");
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.getAttribute("#breaker-panel", "data-mode"), "output");
    assert.equal(await page.evaluate(() => document.activeElement.id), "breaker-mode-output");
    await page.keyboard.press("ArrowLeft");
    assert.equal(await page.getAttribute("#breaker-panel", "data-mode"), "input");

    // Enter submits a material
    await page.fill("#input-mat-title", "回车添加的资料");
    await page.focus("#input-mat-title");
    await page.keyboard.press("Enter");
    assert.equal(await page.locator("#material-list li.material-item").count(), 2);

    // reset clears leftover drafts
    await page.fill("#input-log-output", "未保存的草稿");
    await page.fill("#input-mat-title", "未添加的草稿");
    await page.click("#btn-reset-all");
    assert.equal(await page.inputValue("#input-log-output"), "");
    assert.equal(await page.inputValue("#input-mat-title"), "");

    // wall-clock timers: a throttled interval must not slow the countdown
    await page.evaluate(() => {
      const realNow = Date.now.bind(Date);
      window.__offset = 0;
      Date.now = () => realNow() + window.__offset;
    });
    await page.click("#btn-timer-start");
    await page.click("#btn-breaker-start");
    await page.evaluate(() => { window.__offset = 65000; });
    await page.waitForTimeout(1300);
    const shown = await txt("#timer-display");
    assert.ok(["23:55", "23:54", "23:53"].includes(shown), "timer follows wall clock, got " + shown);
    const breakerShown = await txt("#breaker-input-total");
    assert.ok(["1:05", "1:06", "1:07"].includes(breakerShown), "breaker follows wall clock, got " + breakerShown);
    await page.click("#btn-timer-pause");
    await page.click("#btn-breaker-pause");
    await page.click("#btn-reset-all");

    // hostile markdown in stored material title renders as text only
    await page.evaluate(() => {
      localStorage.setItem("learn_not_hoard_v1", JSON.stringify({ materials: [{ id: "m", title: '<img src=x onerror="window.__xss3=1">', url: "javascript:alert(1)" }] }));
    });
    await page.reload({ waitUntil: "networkidle" });
    assert.equal(await page.locator("#material-list img").count(), 0);
    assert.equal(await page.locator("#material-list a").count(), 0);
    assert.equal(await page.evaluate(() => window.__xss3), undefined);
    await page.click("#btn-reset-all");

    // ---------- round40: storage failures, multiple tabs, local-time display ----------
    {
      const ttxt = async (pg, sel) => ((await pg.textContent(sel)) || "").trim();
      const fresh = async (ctx) => {
        const pg = await ctx.newPage();
        pg.on("pageerror", (err) => pageErrors.push(String(err)));
        await pg.goto(baseUrl, { waitUntil: "networkidle" });
        return pg;
      };
      const tz = await browser.newContext({ ...vp, viewport: vp.viewport, timezoneId: "Asia/Shanghai", acceptDownloads: true });

      // Log timestamps are stored as UTC instants; 16:30Z is 00:30 the next day in UTC+8.
      const tp = await fresh(tz);
      await tp.evaluate(() => {
        localStorage.clear();
        localStorage.setItem("learn_not_hoard_v1", JSON.stringify({ logs: [{ id: "night", output: "凌晨产出", prepMinutes: 1, practiceMinutes: 2, createdAt: "2026-12-27T16:30:00.000Z" }] }));
      });
      await tp.reload({ waitUntil: "networkidle" });
      assert.match(await ttxt(tp, "#log-list .log-head"), /^2026-12-28 00:30 /, "log time is shown in local time");
      await tp.click("#btn-copy-md");
      assert.match(await ttxt(tp, "#md-preview-code"), /\| 2026-12-28 00:30 \|/, "exported log time is local");

      // Download filename uses the local date (00:30 on 12-28 local is still 12-27 in UTC).
      await tp.clock.install({ time: new Date("2026-12-27T16:30:00.000Z") });
      await tp.reload({ waitUntil: "networkidle" });
      const [dl] = await Promise.all([tp.waitForEvent("download"), tp.click("#btn-download-md")]);
      assert.equal(dl.suggestedFilename(), "learn-not-hoard-log-2026-12-28.md", "log download filename uses local date");
      await tz.close();

      // Writes that fail (quota / storage disabled) must not be reported as saved.
      const fq = await browser.newContext({ ...vp, viewport: vp.viewport });
      const qp = await fq.newPage();
      qp.on("pageerror", (err) => pageErrors.push(String(err)));
      await qp.addInitScript(() => {
        Storage.prototype.setItem = function () { throw new DOMException("quota", "QuotaExceededError"); };
      });
      await qp.goto(baseUrl, { waitUntil: "networkidle" });
      await qp.fill("#input-log-output", "配额满时的产出");
      await qp.click("#btn-save-log");
      const logAlert = qp.locator("#log-alert");
      assert.match((await logAlert.textContent()).trim(), /写入失败/, "failed write is reported");
      assert.match((await logAlert.textContent()).trim(), /写入失败/);
      assert.match(await logAlert.getAttribute("class"), /warn|error/);
      await qp.fill("#input-mat-title", "配额满时的资料");
      await qp.click("#btn-add-material");
      assert.match((await qp.textContent("#mat-alert")).trim(), /写入失败/);
      await fq.close();

      // Two open tabs: a save in one tab must not drop what the other tab saved.
      const mt = await browser.newContext({ ...vp, viewport: vp.viewport });
      const tabA = await fresh(mt);
      await tabA.evaluate(() => localStorage.clear());
      await tabA.reload({ waitUntil: "networkidle" });
      const tabB = await fresh(mt);
      await tabA.fill("#input-log-output", "标签A产出");
      await tabA.click("#btn-save-log");
      await tabB.fill("#input-log-output", "标签B产出");
      await tabB.click("#btn-save-log");
      const outputs = await tabA.evaluate(() => JSON.parse(localStorage.getItem("learn_not_hoard_v1")).logs.map((l) => l.output));
      assert.deepEqual([...outputs].sort(), ["标签A产出", "标签B产出"], "second tab must not overwrite the first tab's log");
      await tabA.waitForFunction(() => document.querySelectorAll("#log-list .log-item").length === 2, null, { timeout: 3000 }).catch(() => {});
      assert.equal(await tabA.locator("#log-list .log-item").count(), 2, "first tab shows the other tab's log");

      await tabB.fill("#input-mat-title", "标签B资料");
      await tabB.click("#btn-add-material");
      await tabA.fill("#input-mat-title", "标签A资料");
      await tabA.click("#btn-add-material");
      const titles = await tabA.evaluate(() => JSON.parse(localStorage.getItem("learn_not_hoard_v1")).materials.map((m) => m.title));
      assert.deepEqual([...titles].sort(), ["标签A资料", "标签B资料"], "materials from both tabs survive");

      // Deleting in one tab is not undone by a later save in the other tab.
      await tabB.reload({ waitUntil: "networkidle" });
      await tabA.reload({ waitUntil: "networkidle" });
      await tabB.locator("#log-list .log-item", { hasText: "标签B产出" }).locator("button[data-remove-log]").click();
      await tabA.fill("#input-goal", "标签A改目标");
      await tabA.waitForTimeout(100);
      const afterDelete = await tabA.evaluate(() => JSON.parse(localStorage.getItem("learn_not_hoard_v1")));
      assert.deepEqual(afterDelete.logs.map((l) => l.output), ["标签A产出"], "deletion in the other tab stays deleted");
      assert.equal(afterDelete.goal, "标签A改目标");
      await mt.close();
    }

    // ---------- layout: no horizontal overflow ----------
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 1, "horizontal overflow of " + overflow + "px on " + vp.name);

    assert.deepEqual(consoleErrors, [], vp.name + ": expected 0 console errors");
    assert.deepEqual(pageErrors, [], vp.name + ": expected 0 page errors");
    assert.deepEqual(badResponses, [], vp.name + ": expected 0 failed / >=400 responses");
    assert.deepEqual(externalRequests, [], vp.name + ": expected 0 external requests");
    assert.deepEqual(dialogs, [], vp.name + ": expected no dialogs");
    console.log("E2E_PASS[" + vp.name + "]: 0 console errors, 0 pageerrors, 0 failed requests, 0 external requests, v0.1 regression + breaker + Feynman + SVG + persistence + export verified.");
  } finally {
    await context.close();
  }
}

let browser;
try {
  browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"]
  });
  for (const vp of VIEWPORTS) await runViewport(browser, vp);
  console.log("E2E_ALL_PASS: desktop + mobile");
} finally {
  if (browser) await browser.close();
  server.close();
}
