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
  if (req.url === "/" || req.url === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(htmlContent);
    return;
  }
  res.writeHead(404);
  res.end("Not Found");
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}/`;

const consoleErrors = [];
const pageErrors = [];
const badResponses = [];
const externalRequests = [];

let browser;
try {
  browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"]
  });

  const context = await browser.newContext();
  const page = await context.newPage();

  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  page.on("response", (res) => {
    if (res.status() >= 400) badResponses.push(`${res.status()} ${res.url()}`);
  });
  page.on("request", (req) => {
    const url = req.url();
    if (!url.startsWith(baseUrl) && !url.startsWith("data:") && !url.startsWith("blob:")) {
      externalRequests.push(url);
    }
  });

  await page.goto(baseUrl, { waitUntil: "networkidle" });

  // 1. Module A: Green -> Yellow -> Red -> Reset
  assert.match(await page.textContent("#summary-diag-pill"), /绿灯/);
  await page.click('input[data-qid="q1"]');
  await page.click('input[data-qid="q2"]');
  assert.match(await page.textContent("#summary-diag-pill"), /黄灯/);
  await page.click('input[data-qid="q3"]');
  await page.click('input[data-qid="q4"]');
  assert.match(await page.textContent("#summary-diag-pill"), /红灯/);
  await page.click("#btn-clear-diag");
  assert.match(await page.textContent("#summary-diag-pill"), /绿灯/);
  await page.click('input[data-qid="q2"]');
  await page.click('input[data-qid="q5"]');
  assert.match(await page.textContent("#summary-diag-pill"), /黄灯/);

  // 2. Module B: 3-source hard cap + XSS safety
  await page.fill("#input-deliverable", "15 分钟内跑通 3 条 SQLite LEFT JOIN 查询");
  await page.fill("#input-goal", "掌握 SQL JOIN");
  await page.fill("#input-first-step", "不看文档先手写第 1 条查询");

  // Dangerous URL blocked
  await page.fill("#input-mat-title", "恶意链接测试");
  await page.fill("#input-mat-url", "javascript:alert(1)");
  await page.click("#btn-add-material");
  assert.match(await page.textContent("#mat-alert"), /不安全/);

  // Add 3 valid materials (including XSS payload in title)
  const mats = [
    ['<img src=x onerror="window.__xss=1"> 官方文档', "https://www.sqlite.org/lang_select.html"],
    ["本地样本 CSV", ""],
    ["5 道真题练习", "https://example.com/practice"]
  ];
  for (const [title, url] of mats) {
    await page.fill("#input-mat-title", title);
    await page.fill("#input-mat-url", url);
    await page.click("#btn-add-material");
  }
  assert.equal((await page.textContent("#summary-mat-count")).trim(), "3 / 3");
  assert.equal(await page.evaluate(() => window.__xss), undefined);

  // Attempt 4th material -> Hard gate block
  await page.fill("#input-mat-title", "第 4 份书单");
  await page.fill("#input-mat-url", "");
  await page.click("#btn-add-material");
  assert.match(await page.textContent("#mat-alert"), /硬门禁拦截/);
  assert.equal((await page.textContent("#summary-mat-count")).trim(), "3 / 3");

  // Remove 1 and add replacement
  await page.click("#material-list button[data-remove-mat]");
  assert.equal((await page.textContent("#summary-mat-count")).trim(), "2 / 3");
  await page.fill("#input-mat-title", "替换后的精准章节");
  await page.click("#btn-add-material");
  assert.equal((await page.textContent("#summary-mat-count")).trim(), "3 / 3");

  // 3. Module C: Timer + Session Log + Markdown Export
  assert.equal((await page.textContent("#timer-display")).trim(), "25:00");
  await page.click("#mode-prep");
  assert.equal((await page.textContent("#timer-display")).trim(), "10:00");
  await page.click("#mode-practice");
  assert.equal((await page.textContent("#timer-display")).trim(), "25:00");

  await page.click("#btn-timer-start");
  await page.waitForTimeout(1200);
  const ticked = (await page.textContent("#timer-display")).trim();
  assert.notEqual(ticked, "25:00", "Timer should tick down after starting");
  await page.click("#btn-timer-pause");
  await page.click("#btn-timer-reset");
  assert.equal((await page.textContent("#timer-display")).trim(), "25:00");

  // Empty output blocked
  await page.fill("#input-log-output", "   ");
  await page.click("#btn-save-log");
  assert.match(await page.textContent("#log-alert"), /硬门禁拦截/);

  // Save valid log
  await page.fill("#input-prep-min", "5");
  await page.fill("#input-practice-min", "25");
  await page.fill("#input-log-output", "跑通 3 条 LEFT JOIN 查询并验证 NULL 行为");
  await page.fill("#input-log-blocker", "多表聚合重复计数");
  await page.click("#btn-save-log");
  assert.equal((await page.textContent("#summary-ratio")).trim(), "83.3%");

  // Export Markdown preview
  await page.click("#btn-copy-md");
  const mdText = await page.textContent("#md-preview-code");
  assert.match(mdText, /Learn, Not Hoard · 反囤积学习日志/);
  assert.match(mdText, /累计真实学习占比：83.3%/);
  assert.match(mdText, /跑通 3 条 LEFT JOIN 查询并验证 NULL 行为/);

  // 4. Reload persistence check
  await page.reload({ waitUntil: "networkidle" });
  assert.match(await page.textContent("#summary-diag-pill"), /黄灯/);
  assert.equal((await page.textContent("#summary-mat-count")).trim(), "3 / 3");
  assert.equal((await page.textContent("#summary-ratio")).trim(), "83.3%");
  assert.equal(await page.inputValue("#input-deliverable"), "15 分钟内跑通 3 条 SQLite LEFT JOIN 查询");

  assert.deepEqual(consoleErrors, [], "Expected 0 console errors");
  assert.deepEqual(pageErrors, [], "Expected 0 page errors");
  assert.deepEqual(badResponses, [], "Expected 0 HTTP >= 400 responses");
  assert.deepEqual(externalRequests, [], "Expected 0 external network requests");

  console.log("E2E_PASS: 0 console errors, 0 pageerrors, 0 404s, 0 external requests, full workflow + persistence verified.");
} finally {
  if (browser) await browser.close();
  server.close();
}
