import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const htmlPath = path.resolve(__dirname, "../index.html");
const html = fs.readFileSync(htmlPath, "utf8");

function loadCore() {
  const match = html.match(/<script id="lnh-core">([\s\S]*?)<\/script>/);
  assert.ok(match, "index.html must contain <script id=\"lnh-core\">");
  const sandbox = { URL, Date, Math, Number, String, Array, Object, Set, JSON };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(match[1], sandbox, { filename: "lnh-core.js" });
  assert.ok(sandbox.LearnNotHoard, "LearnNotHoard must be exposed on globalThis");
  return sandbox.LearnNotHoard;
}

const Core = loadCore();

test("index.html has zero external CDN links and includes inline SVG favicon", () => {
  assert.match(html, /rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,/);
  assert.doesNotMatch(html, /<script[^>]+src=/i);
  assert.doesNotMatch(html, /<link[^>]+href="https?:\/\//i);
});

test("Module A: evaluateDiagnostic classifies green (0-1), yellow (2-3), red (4-6) and ignores invalid/duplicate IDs", () => {
  assert.equal(Core.evaluateDiagnostic([]).level, "green");
  assert.equal(Core.evaluateDiagnostic(["q1"]).level, "green");
  assert.equal(Core.evaluateDiagnostic(["q1", "q1", "unknown_q"]).score, 1);
  assert.equal(Core.evaluateDiagnostic(["q1", "q1", "unknown_q"]).level, "green");

  assert.equal(Core.evaluateDiagnostic(["q1", "q2"]).level, "yellow");
  assert.equal(Core.evaluateDiagnostic(["q1", "q2", "q3"]).level, "yellow");

  assert.equal(Core.evaluateDiagnostic(["q1", "q2", "q3", "q4"]).level, "red");
  assert.equal(Core.evaluateDiagnostic(["q1", "q2", "q3", "q4", "q5", "q6"]).level, "red");
  assert.equal(Core.evaluateDiagnostic(["q1", "q2", "q3", "q4", "q5", "q6"]).score, 6);
});

test("Module B: addMaterial enforces 3-source hard cap, deduplication, and non-empty title", () => {
  assert.equal(Core.MAX_MATERIALS, 3);
  let list = [];

  const emptyRes = Core.addMaterial(list, { title: "   ", url: "" });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.code, "EMPTY_TITLE");

  const r1 = Core.addMaterial(list, { title: "SQLite 官方文档", url: "https://www.sqlite.org/lang_select.html" });
  assert.equal(r1.ok, true);
  list = r1.materials;

  const dupRes = Core.addMaterial(list, { title: "sqlite 官方文档", url: "" });
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.code, "DUPLICATE_TITLE");

  const r2 = Core.addMaterial(list, { title: "订单样本 CSV", url: "" });
  assert.equal(r2.ok, true);
  list = r2.materials;

  const r3 = Core.addMaterial(list, { title: "JOIN 练习题 5 道", url: "http://example.com/sql" });
  assert.equal(r3.ok, true);
  list = r3.materials;
  assert.equal(list.length, 3);

  const r4 = Core.addMaterial(list, { title: "第 4 份全网最全书单", url: "https://example.com/4" });
  assert.equal(r4.ok, false);
  assert.equal(r4.code, "LIMIT_REACHED");
  assert.equal(r4.materials.length, 3);

  list = Core.removeMaterial(list, list[0].id);
  assert.equal(list.length, 2);

  const r5 = Core.addMaterial(list, { title: "替换后的新材料", url: "" });
  assert.equal(r5.ok, true);
  assert.equal(r5.materials.length, 3);
});

test("Security: sanitizeUrl blocks javascript:/data: schemes and escapeHtml neutralizes XSS", () => {
  assert.equal(Core.sanitizeUrl("javascript:alert(1)").ok, false);
  assert.equal(Core.sanitizeUrl("DATA:text/html,<script>alert(1)</script>").ok, false);
  assert.equal(Core.sanitizeUrl("not-a-url").ok, false);
  assert.equal(Core.sanitizeUrl("").ok, true);
  assert.equal(Core.sanitizeUrl("https://example.com/a?b=1").ok, true);

  const badMat = Core.addMaterial([], { title: "恶意链接", url: "javascript:alert(1)" });
  assert.equal(badMat.ok, false);
  assert.equal(badMat.code, "INVALID_URL");

  const escaped = Core.escapeHtml('<img src=x onerror="alert(1)"> & \'test\'');
  assert.equal(escaped, "&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;test&#39;");
});

test("Module C: timer state machine transitions cleanly across practice and prep modes", () => {
  let t = Core.createTimerState("practice");
  assert.equal(t.durationSec, 1500);
  assert.equal(t.remainingSec, 1500);
  assert.equal(t.status, "idle");
  assert.equal(Core.formatSeconds(t.remainingSec), "25:00");

  // Tick while idle should do nothing
  t = Core.tickTimer(t, 10);
  assert.equal(t.remainingSec, 1500);

  t = Core.startTimer(t);
  assert.equal(t.status, "running");
  t = Core.tickTimer(t, 65);
  assert.equal(t.remainingSec, 1435);
  assert.equal(t.elapsedSec, 65);
  assert.equal(Core.formatSeconds(t.remainingSec), "23:55");

  t = Core.pauseTimer(t);
  assert.equal(t.status, "paused");
  t = Core.tickTimer(t, 10);
  assert.equal(t.remainingSec, 1435);

  t = Core.startTimer(t);
  t = Core.tickTimer(t, 2000);
  assert.equal(t.remainingSec, 0);
  assert.equal(t.status, "completed");

  // Starting from completed resets duration
  t = Core.startTimer(t);
  assert.equal(t.status, "running");
  assert.equal(t.remainingSec, 1500);

  t = Core.resetTimer(t, "prep");
  assert.equal(t.mode, "prep");
  assert.equal(t.durationSec, 600);
  assert.equal(Core.formatSeconds(t.remainingSec), "10:00");
  assert.equal(t.status, "idle");
});

test("Module C: calculateLearningRatio, addSessionLog, and computeAggregateStats handle thresholds and boundaries", () => {
  assert.deepEqual({ ...Core.calculateLearningRatio(0, 0) }, {
    ok: true,
    ratio: 0,
    total: 0,
    level: "empty",
    label: "尚无时长"
  });
  assert.equal(Core.calculateLearningRatio(-1, 10).ok, false);
  assert.equal(Core.calculateLearningRatio(NaN, 10).ok, false);

  const high = Core.calculateLearningRatio(5, 25);
  assert.equal(high.ratio, 83.3);
  assert.equal(high.level, "green");

  const mid = Core.calculateLearningRatio(15, 15);
  assert.equal(mid.ratio, 50);
  assert.equal(mid.level, "yellow");

  const low = Core.calculateLearningRatio(20, 5);
  assert.equal(low.ratio, 20);
  assert.equal(low.level, "red");

  const noOutput = Core.addSessionLog([], { prepMinutes: 5, practiceMinutes: 25, output: "   " });
  assert.equal(noOutput.ok, false);
  assert.equal(noOutput.code, "EMPTY_OUTPUT");

  const zeroDur = Core.addSessionLog([], { prepMinutes: 0, practiceMinutes: 0, output: "写了代码" });
  assert.equal(zeroDur.ok, false);
  assert.equal(zeroDur.code, "INVALID_DURATION");

  let logs = [];
  logs = Core.addSessionLog(logs, { prepMinutes: 10, practiceMinutes: 20, output: "产出 1", createdAt: "2026-12-22T05:00:00Z" }).logs;
  logs = Core.addSessionLog(logs, { prepMinutes: 5, practiceMinutes: 25, output: "产出 2", createdAt: "2026-12-22T06:00:00Z" }).logs;
  const stats = Core.computeAggregateStats(logs);
  assert.equal(stats.sessionCount, 2);
  assert.equal(stats.totalPrep, 15);
  assert.equal(stats.totalPractice, 45);
  assert.equal(stats.ratio, 75);
  assert.equal(stats.level, "green");
});

test("Markdown export escapes table pipes/newlines and normalizes state safely", () => {
  const dirty = Core.normalizeState({
    checkedIds: ["q1", "q2", "q3", "q4", "bad"],
    goal: "测试目标",
    deliverable: "15 分钟最小产出",
    materials: [
      { id: "1", title: "材料1", url: "https://example.com/1" },
      { id: "2", title: "材料2", url: "javascript:alert(1)" },
      { id: "3", title: "材料3", url: "" },
      { id: "4", title: "超限材料4", url: "" }
    ],
    logs: [
      {
        id: "l1",
        createdAt: "2026-12-22T05:30:00Z",
        prepMinutes: 5,
        practiceMinutes: 25,
        output: "跑通 A | B\n换行测试",
        blocker: "卡点 | 说明"
      }
    ]
  });

  assert.equal(dirty.materials.length, 3);
  assert.equal(dirty.materials[1].url, "");

  const md = Core.exportMarkdown(Object.assign({}, dirty, { exportedAt: "2026-12-22T06:00:00Z" }));
  assert.match(md, /红灯 · 重度资料囤积/);
  assert.match(md, /15 分钟最小产出/);
  assert.ok(md.includes("[材料1](https://example.com/1)"));
  assert.doesNotMatch(md, /javascript:/i);
  assert.ok(md.includes("跑通 A \\| B 换行测试"));
  assert.match(md, /累计真实学习占比：83.3%/);
});
