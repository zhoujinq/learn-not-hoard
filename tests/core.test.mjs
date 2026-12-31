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
  const match = html.match(/<script id="core-logic">([\s\S]*?)<\/script>/);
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

// ===================== v0.2.0 =====================
const repoRoot = path.resolve(__dirname, "..");

test("v0.2.0: pure logic lives in <script id=\"core-logic\"> and exports the new API", () => {
  assert.match(html, /<script id="core-logic">/);
  for (const fn of [
    "createBreakerState", "evaluateBreaker", "tickBreaker", "simulateBreaker", "switchBreakerMode",
    "computeInputOutputRatio", "validateFeynmanCard", "addFeynmanRecord", "parseLoopStorage",
    "aggregateLast7Days", "renderWeeklyChartSvg", "exportWeeklyMarkdown", "createSampleLoopRecords"
  ]) {
    assert.equal(typeof Core[fn], "function", fn + " must be exported");
  }
});

test("v0.2.0 Module D: breaker trips exactly when continuous input >= threshold AND zero output", () => {
  assert.deepEqual([...Core.BREAKER_THRESHOLDS], [5, 10, 15, 20]);
  assert.equal(Core.DEFAULT_BREAKER_THRESHOLD_MIN, 15);
  assert.equal(Core.createBreakerState().thresholdMin, 15);
  assert.equal(Core.createBreakerState(7).thresholdMin, 15, "unsupported threshold falls back to 15");
  assert.equal(Core.normalizeThresholdMin("5"), 5);

  let b = Core.createBreakerState(15);
  b = Core.simulateBreaker(b, 14);
  let ev = Core.evaluateBreaker(b);
  assert.equal(ev.tripped, false);
  assert.equal(ev.phase, "warning", "14/15 min of input with zero output is a warning");
  assert.equal(ev.remainingToTripSec, 60);

  b = Core.simulateBreaker(b, 1);
  ev = Core.evaluateBreaker(b);
  assert.equal(b.streakInputSec, 900);
  assert.equal(ev.tripped, true, "exactly 15:00 continuous input with zero output must trip");
  assert.equal(ev.phase, "tripped");

  // threshold 5 for quick tests
  let b5 = Core.simulateBreaker(Core.createBreakerState(5), 5);
  assert.equal(Core.evaluateBreaker(b5).tripped, true);
  let b20 = Core.simulateBreaker(Core.createBreakerState(20), 19);
  assert.equal(Core.evaluateBreaker(b20).tripped, false);
  b20 = Core.setBreakerThreshold(b20, 15);
  assert.equal(Core.evaluateBreaker(b20).tripped, true, "lowering threshold to 15 trips an existing 19 min streak");

  // tick only advances while running
  let idle = Core.createBreakerState(5);
  assert.equal(Core.tickBreaker(idle, 600).inputSec, 0);
  let running = Core.startBreaker(Core.createBreakerState(5));
  running = Core.tickBreaker(running, 299);
  assert.equal(Core.evaluateBreaker(running).tripped, false);
  running = Core.tickBreaker(running, 1);
  assert.equal(Core.evaluateBreaker(running).tripped, true);
});

test("v0.2.0 Module D: switching to output mode, >=1 min real output clears the breaker; output blocks later trips", () => {
  let b = Core.simulateBreaker(Core.createBreakerState(15), 15);
  assert.equal(Core.evaluateBreaker(b).tripped, true);

  b = Core.switchBreakerMode(b, "output");
  let ev = Core.evaluateBreaker(b);
  assert.equal(b.mode, "output");
  assert.equal(ev.tripped, true, "merely switching mode does not clear the breaker");
  assert.equal(ev.phase, "awaiting_output");

  assert.equal(b.outputSec, 0, "switching mode alone produces no output");

  b = Core.simulateBreaker(b, 0.5);
  ev = Core.evaluateBreaker(b);
  assert.equal(b.outputSec, 30);
  assert.equal(ev.tripped, false, "real output means no longer zero output, breaker clears");
  assert.equal(b.streakInputSec, 0);

  // later long input streaks do not trip once the session has output
  b = Core.switchBreakerMode(b, "input");
  b = Core.simulateBreaker(b, 30);
  assert.equal(Core.evaluateBreaker(b).tripped, false);
  assert.equal(b.inputSec, 15 * 60 + 30 * 60);
});

test("v0.2.0 Module D: computeInputOutputRatio reports input:output ratio and output share", () => {
  const zero = Core.computeInputOutputRatio(0, 0);
  assert.equal(zero.ratioLabel, "—");
  assert.equal(zero.outputShare, 0);

  const noOut = Core.computeInputOutputRatio(900, 0);
  assert.equal(noOut.ratio, null);
  assert.equal(noOut.ratioLabel, "∞");
  assert.equal(noOut.outputShare, 0);
  assert.equal(noOut.level, "red");

  const r = Core.computeInputOutputRatio(600, 900);
  assert.equal(r.ratio, 0.67);
  assert.equal(r.ratioLabel, "0.67 : 1");
  assert.equal(r.outputShare, 60);
  assert.equal(r.level, "green");

  assert.equal(Core.computeInputOutputRatio(600, 400).outputShare, 40);
  assert.equal(Core.computeInputOutputRatio(600, 400).level, "yellow");
  assert.equal(Core.computeInputOutputRatio(800, 200).level, "red");
  assert.equal(Core.computeInputOutputRatio(-1, 2).ok, false);

  assert.deepEqual({ ...Core.breakerMinutes({ inputSec: 930, outputSec: 615 }) }, { inputMinutes: 15.5, outputMinutes: 10.3 });
  assert.equal(Core.formatClock(900), "15:00");
  assert.equal(Core.formatClock(65), "1:05");
});

const GOOD_CARD = {
  mechanism: "LEFT JOIN 保留左表全部行，右表没有匹配时补 NULL；把右表条件写进 WHERE 会删掉这些 NULL 行。",
  counterexample: "反例：想保留没有订单的用户时，把订单状态写在 WHERE 里，结果退化成 INNER JOIN。",
  exercise: "手写 3 条 LEFT JOIN 查询，分别把右表条件放在 ON 和 WHERE，对比返回行数。"
};

test("v0.2.0 Module E: Feynman 3-question validation rejects empty, short, perfunctory, repetitive, copy-paste and duplicate answers", () => {
  const good = Core.validateFeynmanCard(GOOD_CARD);
  assert.equal(good.valid, true);
  assert.equal(good.passed, 3);

  assert.equal(Core.validateFeynmanCard({}).passed, 0);
  assert.equal(Core.validateFeynmanCard({ ...GOOD_CARD, exercise: "" }).valid, false);
  assert.equal(Core.validateFeynmanCard({ ...GOOD_CARD, exercise: "" }).passed, 2);

  const short = Core.validateFeynmanAnswer("左连接保留左表", "mechanism");
  assert.equal(short.ok, false);
  assert.equal(short.code, "TOO_SHORT");

  assert.equal(Core.validateFeynmanAnswer("懂了。", "mechanism").code, "PERFUNCTORY");
  assert.equal(Core.validateFeynmanAnswer("OK", "exercise").code, "PERFUNCTORY");
  assert.equal(Core.validateFeynmanAnswer("哈哈哈哈哈哈哈哈哈哈哈哈", "mechanism").code, "REPETITIVE");
  assert.equal(Core.validateFeynmanAnswer("摘自官方文档：LEFT JOIN 返回左表中的所有行，即使右表中没有匹配。", "mechanism").code, "COPY_PASTE");
  assert.equal(Core.validateFeynmanAnswer("“LEFT JOIN 返回左表中的所有行，即使右表中没有匹配的行。”", "mechanism").code, "COPY_PASTE");

  const dup = Core.validateFeynmanCard({ mechanism: GOOD_CARD.mechanism, counterexample: GOOD_CARD.mechanism, exercise: GOOD_CARD.mechanism });
  assert.equal(dup.valid, false);
  assert.equal(dup.results.mechanism.code, "DUPLICATE");

  // whitespace does not count toward length
  assert.equal(Core.validateFeynmanAnswer("一 二 三 四 五 六", "mechanism").code, "TOO_SHORT");
});

test("v0.2.0 Module E: addFeynmanRecord stores structured record; rejects zero output, bad minutes and bad dates", () => {
  const now = new Date(2026, 11, 22, 10, 0, 0);
  const res = Core.addFeynmanRecord([], { ...GOOD_CARD, inputMinutes: "10", outputMinutes: "25", topic: "SQL" }, now);
  assert.equal(res.ok, true);
  assert.equal(res.record.date, "2026-12-22");
  assert.equal(res.record.inputMinutes, 10);
  assert.equal(res.record.outputMinutes, 25);
  assert.equal(res.record.outputShare, 71.4);
  assert.equal(res.record.mechanism, GOOD_CARD.mechanism);
  assert.equal(res.records.length, 1);

  const incomplete = Core.addFeynmanRecord([], { ...GOOD_CARD, counterexample: "略", outputMinutes: 10 }, now);
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.code, "FEYNMAN_INCOMPLETE");
  assert.match(incomplete.error, /硬门禁拦截/);

  assert.equal(Core.addFeynmanRecord([], { ...GOOD_CARD, inputMinutes: 20, outputMinutes: 0 }, now).code, "ZERO_OUTPUT");
  assert.equal(Core.addFeynmanRecord([], { ...GOOD_CARD, inputMinutes: -1, outputMinutes: 5 }, now).code, "INVALID_MINUTES");
  assert.equal(Core.addFeynmanRecord([], { ...GOOD_CARD, inputMinutes: "abc", outputMinutes: 5 }, now).code, "INVALID_MINUTES");
  assert.equal(Core.addFeynmanRecord([], { ...GOOD_CARD, outputMinutes: 5, date: "2026-02-30" }, now).code, "INVALID_DATE");
  assert.equal(Core.addFeynmanRecord([], { ...GOOD_CARD, outputMinutes: 5, date: "2026-12-20" }, now).record.date, "2026-12-20");
});

test("v0.2.0 persistence: corrupt or tampered loop storage falls back safely", () => {
  assert.deepEqual([...Core.parseLoopStorage("{not json").records], []);
  assert.equal(Core.parseLoopStorage("{not json").recovered, true);
  assert.equal(Core.parseLoopStorage("null").recovered, true);
  assert.equal(Core.parseLoopStorage(null).recovered, false);

  const tampered = JSON.stringify({
    records: [
      { ...GOOD_CARD, id: "ok", date: "2026-12-21", inputMinutes: 5, outputMinutes: 10 },
      { ...GOOD_CARD, id: "bad-date", date: "yesterday", inputMinutes: 5, outputMinutes: 10 },
      { ...GOOD_CARD, id: "zero-out", date: "2026-12-21", inputMinutes: 5, outputMinutes: 0 },
      { ...GOOD_CARD, id: "incomplete", date: "2026-12-21", inputMinutes: 5, outputMinutes: 10, exercise: "" },
      "garbage",
      null
    ],
    breaker: { mode: "output", status: "running", thresholdMin: 10, inputSec: 120, outputSec: 30, streakInputSec: 500 }
  });
  const parsed = Core.parseLoopStorage(tampered);
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].id, "ok");
  assert.equal(parsed.breaker.mode, "output");
  assert.equal(parsed.breaker.status, "paused", "running timer comes back paused after reload");
  assert.equal(parsed.breaker.thresholdMin, 10);
  assert.equal(parsed.breaker.streakInputSec, 120, "streak cannot exceed total input");

  const legacyArray = Core.parseLoopStorage(JSON.stringify([{ ...GOOD_CARD, date: "2026-12-21", inputMinutes: 5, outputMinutes: 10 }]));
  assert.equal(legacyArray.records.length, 1);
});

test("v0.2.0 Module F: aggregateLast7Days buckets by local date, ignores out-of-window records, computes output share target 60%", () => {
  const mk = (date, inputMinutes, outputMinutes) => ({ ...GOOD_CARD, date, inputMinutes, outputMinutes });
  const recs = [
    mk("2026-12-22", 10, 30),
    mk("2026-12-22", 5, 5),
    mk("2026-12-16", 30, 10),
    mk("2026-12-15", 100, 0 + 100), // one day before window -> ignored
    mk("2026-12-23", 100, 100) // future -> ignored
  ];
  const s = Core.aggregateLast7Days(recs, "2026-12-22");
  assert.equal(s.days.length, 7);
  assert.equal(s.startDate, "2026-12-16");
  assert.equal(s.endDate, "2026-12-22");
  assert.deepEqual([...s.days.map((d) => d.date)], ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22"]);
  assert.equal(s.days[6].inputMinutes, 15);
  assert.equal(s.days[6].outputMinutes, 35);
  assert.equal(s.days[6].loops, 2);
  assert.equal(s.days[0].loops, 1);
  assert.equal(s.days[3].loops, 0);
  assert.equal(s.totalInput, 45);
  assert.equal(s.totalOutput, 45);
  assert.equal(s.totalLoops, 3);
  assert.equal(s.activeDays, 2);
  assert.equal(s.outputShare, 50);
  assert.equal(s.meetsTarget, false);
  assert.equal(s.level, "yellow");

  const exactly60 = Core.aggregateLast7Days([mk("2026-12-22", 40, 60)], "2026-12-22");
  assert.equal(exactly60.outputShare, 60);
  assert.equal(exactly60.meetsTarget, true);
  assert.equal(exactly60.level, "green");

  const low = Core.aggregateLast7Days([mk("2026-12-22", 80, 20)], "2026-12-22");
  assert.equal(low.level, "red");

  const empty = Core.aggregateLast7Days([], "2026-12-22");
  assert.equal(empty.hasData, false);
  assert.equal(empty.level, "empty");
  assert.equal(empty.meetsTarget, false);

  // month boundary
  const mb = Core.aggregateLast7Days([mk("2026-12-31", 1, 1)], "2027-01-02");
  assert.equal(mb.startDate, "2026-12-27");
  assert.equal(mb.days[4].loops, 1);

  const samples = Core.createSampleLoopRecords("2026-12-22");
  assert.equal(samples.length, 6);
  for (const r of samples) assert.equal(Core.validateFeynmanCard(r).valid, true, "sample records must pass Feynman validation");
  assert.equal(Core.aggregateLast7Days(samples, "2026-12-22").totalLoops, 6);
});

test("v0.2.0 Module F: pure SVG chart renders 7 day groups and escapes injected attributes", () => {
  const s = Core.aggregateLast7Days(Core.createSampleLoopRecords("2026-12-22"), "2026-12-22");
  const svg = Core.renderWeeklyChartSvg(s);
  assert.match(svg, /^<svg /);
  assert.equal((svg.match(/class="bar-input"/g) || []).length, 7);
  assert.equal((svg.match(/class="bar-output"/g) || []).length, 7);
  assert.equal((svg.match(/<g data-day=/g) || []).length, 7);
  assert.doesNotMatch(svg, /<script|onload=|href=/i);
  assert.doesNotMatch(svg, /NaN/);

  const evil = Core.aggregateLast7Days([], "2026-12-22");
  evil.days[0].date = '"><script>alert(1)</script>';
  const evilSvg = Core.renderWeeklyChartSvg(evil);
  assert.doesNotMatch(evilSvg, /<script>/);
  assert.match(evilSvg, /&quot;&gt;&lt;script&gt;/);

  const emptySvg = Core.renderWeeklyChartSvg(Core.aggregateLast7Days([], "2026-12-22"));
  assert.match(emptySvg, /近 7 天暂无费曼闭环记录/);
});

test("v0.2.0 Module F: weekly Markdown export contains totals, daily table, Feynman answers and escapes pipes", () => {
  const recs = Core.createSampleLoopRecords("2026-12-22");
  recs[0] = { ...recs[0], mechanism: "管道 | 与\n换行 " + recs[0].mechanism };
  const md = Core.exportWeeklyMarkdown(recs, "2026-12-22", "2026-12-22T12:00:00Z");
  assert.match(md, /近 7 天输入 vs 输出周复盘/);
  assert.match(md, /统计区间：2026-12-16 至 2026-12-22/);
  assert.match(md, /7 天总输出占比：62.3%/);
  assert.match(md, /有效费曼闭环：6 次，覆盖 6 \/ 7 天/);
  assert.equal((md.match(/^\| 2026-12-\d\d \| 周/gm) || []).length, 7);
  assert.match(md, /① 核心机制：/);
  assert.match(md, /② 反例 \/ 边界：/);
  assert.match(md, /③ 最小练习 \/ 产物：/);
  assert.ok(md.includes("管道 \\| 与 换行"));
  assert.match(md, /## 下周动作/);

  const emptyMd = Core.exportWeeklyMarkdown([], "2026-12-22", "x");
  assert.match(emptyMd, /本周暂无有效费曼闭环记录/);
});

test("v0.2.0 security: XSS payloads in Feynman answers are escaped when rendered and stored as plain text", () => {
  const payload = '<img src=x onerror="alert(1)">';
  const res = Core.addFeynmanRecord([], {
    mechanism: payload + " 这是一段足够长的机制说明文字用于通过长度校验",
    counterexample: GOOD_CARD.counterexample,
    exercise: GOOD_CARD.exercise,
    outputMinutes: 5
  }, new Date(2026, 11, 22));
  assert.equal(res.ok, true);
  const escaped = Core.escapeHtml(res.record.mechanism);
  assert.doesNotMatch(escaped, /<img/);
  assert.match(escaped, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);

  const app = html.match(/<script id="lnh-v2-app">([\s\S]*?)<\/script>/)[1];
  assert.match(app, /e\(r\.mechanism\)/);
  assert.doesNotMatch(app, /innerHTML\s*=\s*[^;]*\.value/, "user input must never be assigned to innerHTML directly");
});

test("v0.2.0 UI: modules D/E/F controls exist, thresholds 5/10/15/20 selectable, still zero external dependencies", () => {
  for (const id of [
    "breaker-mode-input", "breaker-mode-output", "breaker-clock", "btn-breaker-step1", "btn-breaker-step5", "btn-breaker-demo",
    "breaker-threshold", "btn-breaker-to-output", "breaker-alert", "btn-breaker-to-feynman",
    "feynman-mechanism", "feynman-counterexample", "feynman-exercise", "btn-save-feynman", "btn-load-feynman-sample",
    "week-chart", "btn-copy-week-md", "btn-download-week-md"
  ]) {
    assert.match(html, new RegExp('id="' + id + '"'), "missing #" + id);
  }
  const sel = html.match(/<select id="breaker-threshold">([\s\S]*?)<\/select>/)[1];
  assert.deepEqual([...sel.matchAll(/value="(\d+)"/g)].map((m) => Number(m[1])), [5, 10, 15, 20]);
  assert.match(sel, /value="15" selected/);
  assert.doesNotMatch(html, /<script[^>]+src=/i);
  assert.doesNotMatch(html, /<link[^>]+href="(?!data:)/i);
  assert.doesNotMatch(html, /@import|url\(\s*['"]?https?:/i);
  assert.doesNotMatch(html, /<(img|iframe|audio|video|source)[^>]+src="https?:/i);
});

test("v0.2.0 privacy scan: repository contains only generic anonymous examples", () => {
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      if (name === ".git" || name === "node_modules") continue;
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(repoRoot);
  assert.ok(files.length >= 5);
  const bs = String.fromCharCode(92);
  const patterns = [
    [new RegExp("gavin" + "zhou", "i"), "local username"],
    [new RegExp("[A-Z]:" + bs + bs + "(Users|" + "私人" + "资料)"), "Windows personal path"],
    [new RegExp("/" + "Users" + "/[a-z]", "i"), "macOS personal path"],
    [new RegExp("/" + "home" + "/box"), "box path"],
    [/[\w.+-]+@(gmail|qq|outlook|163|126|hotmail)\.[a-z]+/i, "personal email"],
    [/(?<!\d)1[3-9]\d{9}(?!\d)/, "CN mobile number"],
    [/\b\d{4}-\d{4}-\d{4}\b/, "payment profile id"],
    [new RegExp(["娜" + "娜", "陈" + "医生", "天" + "书", "周" + "锦全", "豆" + "包", "星" + "尘", "TP-" + "Link", "醴" + "陵", "马来" + "西亚", "蒋" + "老师"].join("|"), "i"), "private name or context"],
    [new RegExp("WeChat" + "Bridge|Fl" + "Clash", "i"), "private tooling"]
  ];
  const hits = [];
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    for (const [re, label] of patterns) {
      if (re.test(text)) hits.push(path.relative(repoRoot, f) + ": " + label);
    }
  }
  assert.deepEqual(hits, []);
});

test("v0.2.1 paired link: header and footer link back to learn-by-using-quests with the correct URLs", () => {
  const header = html.match(/<header class="hero">([\s\S]*?)<\/header>/);
  const footer = html.match(/<footer>([\s\S]*?)<\/footer>/);
  assert.ok(header && footer, "header and footer must exist");
  const top = header[1].match(/<a class="pair-link" id="pair-link-top" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
  assert.ok(top, "header must contain #pair-link-top");
  assert.equal(top[1], "https://zhoujinq.github.io/learn-by-using-quests/");
  assert.match(top[2], /管住只囤不练留在本页；要生成必须用到知识点、做错有真实后果的情境任务 → 用以促学工作台/);
  const bottom = footer[1].match(/<span class="pair-foot" id="pair-link-bottom">([\s\S]*?)<\/span>/);
  assert.ok(bottom, "footer must contain #pair-link-bottom");
  const hrefs = [...bottom[1].matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(hrefs, [
    "https://zhoujinq.github.io/learn-by-using-quests/",
    "https://github.com/zhoujinq/learn-by-using-quests"
  ]);
  // paired links are plain anchors: no external resource is loaded by the page itself
  assert.doesNotMatch(html, /<(script|link|img|iframe)[^>]+(src|href)="https?:\/\//i);
});

test("v0.2.5 version metadata: package.json, README and CHANGELOG agree on 0.2.5", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  assert.equal(pkg.version, "0.2.5");
  const readme = fs.readFileSync(path.join(repoRoot, "README.md"), "utf8");
  assert.match(readme, /当前版本：\*\*v0\.2\.5\*\*/);
  assert.match(readme, /https:\/\/zhoujinq\.github\.io\/learn-by-using-quests\//);
  assert.match(readme, /https:\/\/github\.com\/zhoujinq\/learn-by-using-quests/);
  const changelog = fs.readFileSync(path.join(repoRoot, "CHANGELOG.md"), "utf8");
  assert.match(changelog, /^## \[0\.2\.5\] - \d{4}-\d{2}-\d{2}$/m);
});
// ===================== hardening round =====================
const GOOD_LOOP = {
  mechanism: "浏览器再次请求时带上 If-None-Match，服务器比对 ETag 一致就返回 304，不再重传正文。",
  counterexample: "如果响应内容每次动态生成且字节不同，ETag 会一直变化，此时缓存校验基本不起作用。",
  exercise: "用 curl -I 连续请求本地静态服务两次，第二次带 If-None-Match，确认返回 304。"
};

test("hardening: stored logs reject boolean/array/null/object minutes instead of coercing them", () => {
  for (const bad of [true, false, [5], null, {}, "", "0x10", "Infinity", "NaN"]) {
    const s = Core.normalizeState({ logs: [{ id: "a", output: "产出", prepMinutes: bad, practiceMinutes: 10 }] });
    assert.equal(s.logs.length, 0, "prepMinutes=" + JSON.stringify(bad) + " must be dropped");
  }
  const ok = Core.normalizeState({ logs: [{ id: "a", output: "产出", prepMinutes: "5", practiceMinutes: 25 }] });
  assert.equal(ok.logs.length, 1);
  assert.equal(ok.logs[0].ratio, 83.3);
  assert.equal(Core.readStrictNumber("1e3"), 1000);
  assert.equal(Core.readStrictNumber(true), null);
});

test("hardening: duplicate, missing or non-string ids are made unique so one delete removes one item", () => {
  const s = Core.normalizeState({
    materials: [{ id: "dup", title: "A" }, { id: "dup", title: "B" }, { id: 7, title: "C" }],
    logs: [
      { id: "L", output: "o1", prepMinutes: 1, practiceMinutes: 2 },
      { id: "L", output: "o2", prepMinutes: 1, practiceMinutes: 2 },
      { output: "o3", prepMinutes: 1, practiceMinutes: 2 }
    ]
  });
  assert.equal(new Set(s.materials.map((m) => m.id)).size, 3);
  assert.equal(new Set(s.logs.map((l) => l.id)).size, 3);
  assert.equal(Core.removeMaterial(s.materials, "dup").length, 2);

  const loops = Core.normalizeLoopRecords([
    { ...GOOD_LOOP, id: "R", date: "2026-12-20", inputMinutes: 1, outputMinutes: 5 },
    { ...GOOD_LOOP, id: "R", date: "2026-12-21", inputMinutes: 1, outputMinutes: 5 },
    { ...GOOD_LOOP, id: "loop_2", date: "2026-12-22", inputMinutes: 1, outputMinutes: 5 }
  ]);
  assert.equal(loops.length, 3);
  assert.equal(new Set(loops.map((r) => r.id)).size, 3);
});

test("hardening: stored materials obey the duplicate-title gate and non-string urls are dropped", () => {
  const s = Core.normalizeState({
    materials: [{ title: "Same" }, { title: " same " }, { title: "Other", url: { href: "https://x.com" } }]
  });
  assert.equal(s.materials.length, 2);
  assert.equal(s.materials[1].url, "");
});

test("hardening: oversized record lists and storage payloads are bounded", () => {
  const logs = Array.from({ length: 5000 }, (_, i) => ({ id: "l" + i, output: "o", prepMinutes: 1, practiceMinutes: 1 }));
  assert.equal(Core.normalizeState({ logs }).logs.length, Core.MAX_LOGS);
  const recs = Array.from({ length: 3000 }, (_, i) => ({ ...GOOD_LOOP, id: "r" + i, date: "2026-12-20", inputMinutes: 1, outputMinutes: 2 }));
  assert.equal(Core.normalizeLoopRecords(recs).length, Core.MAX_LOOP_RECORDS);
  assert.equal(Core.isOversizedStorage("x".repeat(Core.MAX_STORAGE_CHARS + 1)), true);
  assert.equal(Core.isOversizedStorage("{}"), false);
  const big = Core.parseLoopStorage("[" + " ".repeat(Core.MAX_STORAGE_CHARS) + "]");
  assert.equal(big.recovered, true);
  assert.equal(big.records.length, 0);
});

test("hardening: invalid or hostile createdAt values are cleared", () => {
  const mk = (createdAt) => Core.normalizeState({ logs: [{ output: "o", prepMinutes: 1, practiceMinutes: 2, createdAt }] }).logs[0].createdAt;
  assert.equal(mk("<img src=x>\n|"), "");
  assert.equal(mk("not a date"), "");
  assert.equal(mk(12345), "");
  assert.equal(mk("2026-12-22T05:30:00Z"), "2026-12-22T05:30:00Z");
  const added = Core.addSessionLog([], { output: "o", prepMinutes: 1, practiceMinutes: 2, createdAt: "garbage | x" });
  assert.match(added.item.createdAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("hardening: prototype-key payloads never pollute Object.prototype", () => {
  const payload = '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"records":[],"goal":"g"}';
  Core.normalizeState(JSON.parse(payload));
  Core.parseLoopStorage(payload);
  Core.aggregateLast7Days([{ date: "__proto__", inputMinutes: 1, outputMinutes: 1 }, { date: "constructor", inputMinutes: 1, outputMinutes: 1 }], "2026-12-26");
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

test("hardening: breaker storage rejects coerced seconds and caps absurd durations", () => {
  const b = Core.normalizeBreakerState({ inputSec: true, outputSec: [3], streakInputSec: "5", status: "paused" });
  assert.equal(b.inputSec, 0);
  assert.equal(b.outputSec, 0);
  const huge = Core.normalizeBreakerState({ inputSec: 1e15, streakInputSec: 1e15 });
  assert.equal(huge.inputSec, Core.MAX_BREAKER_SEC);
  assert.ok(Core.formatClock(huge.streakInputSec).length <= 8);
  const numeric = Core.normalizeBreakerState({ inputSec: "120", streakInputSec: "60" });
  assert.equal(numeric.inputSec, 120);
  assert.equal(numeric.streakInputSec, 60);
});

test("hardening: loop records reject boolean/array minutes and minutes beyond one day", () => {
  const base = { ...GOOD_LOOP, date: "2026-12-20" };
  assert.equal(Core.normalizeLoopRecords([{ ...base, inputMinutes: true, outputMinutes: [5] }]).length, 0);
  assert.equal(Core.normalizeLoopRecords([{ ...base, inputMinutes: 1, outputMinutes: null }]).length, 0);
  assert.equal(Core.normalizeLoopRecords([{ ...base, inputMinutes: 1e9, outputMinutes: 5 }]).length, 0);
  assert.equal(Core.normalizeLoopRecords([{ ...base, inputMinutes: "10", outputMinutes: "5" }]).length, 1);
  assert.equal(Core.addFeynmanRecord([], { ...GOOD_LOOP, inputMinutes: true, outputMinutes: 5 }).code, "INVALID_MINUTES");
  assert.equal(Core.addFeynmanRecord([], { ...GOOD_LOOP, inputMinutes: 1, outputMinutes: [5] }).code, "INVALID_MINUTES");
});

test("hardening: Markdown export neutralizes link injection, raw HTML, backticks and lone CR", () => {
  const md = Core.exportMarkdown({
    deliverable: "a\rb ``` <img src=x onerror=alert(1)>",
    materials: [{ title: "a](javascript:alert(1)) [b", url: "https://example.com/a)b" }],
    logs: [{ createdAt: "x", prepMinutes: "1|", practiceMinutes: 1, ratio: "<x>|", output: "```\r|", blocker: "c:\\tmp" }]
  });
  const link = md.split("\n").find((l) => /^1\. /.test(l));
  assert.equal(link, "1. [a\\]\\(javascript:alert\\(1\\)\\) \\[b](https://example.com/a%29b)");
  assert.ok(md.includes(String.fromCharCode(92) + "<img src=x"), "raw HTML must be backslash-escaped");
  assert.doesNotMatch(md, /\r/);
  assert.doesNotMatch(md, /[^\\]```/);
  const row = md.split("\n").find((l) => l.startsWith("| x"));
  assert.equal(row, "| x | - | 1 | - | \\`\\`\\` \\| | c:\\\\tmp |");

  const week = Core.exportWeeklyMarkdown([{ ...GOOD_LOOP, date: "2026-12-22", topic: "<b>`t`</b>", inputMinutes: "3|", outputMinutes: 5, outputShare: "<i>" }], "2026-12-22", "2026-12-22T00:00:00Z");
  assert.doesNotMatch(week, /<b>|<i>/);
  assert.match(week, /输入 - 分钟 \/ 输出 5 分钟（输出占比 -）/);
});


test("review: 1000 maximally filled loop records (worst-case JSON escaping) serialize and reload without data loss", () => {
  const ctl = "\u0001"; // JSON.stringify escapes U+0001 as \u0001 (6 chars); lone surrogates expand the same way
  const worstCreatedAt = "2026-12-22" + ctl.repeat(30); // 40 chars, accepted by Date.parse
  const mk = (i, fill) => ({
    id: fill.repeat(76) + String(i).padStart(4, "0"),
    date: "2026-12-20",
    createdAt: fill === ctl ? worstCreatedAt : "2026-12-22" + fill.repeat(30),
    topic: fill.repeat(140),
    inputMinutes: 0.1,
    outputMinutes: 1440,
    mechanism: ("除非" + fill.repeat(600)).slice(0, 600),
    counterexample: ("但是" + fill.repeat(600)).slice(0, 600),
    exercise: ("反例" + fill.repeat(600)).slice(0, 600)
  });
  const breaker = Core.normalizeBreakerState({ inputSec: 604800, outputSec: 604800, streakInputSec: 604800, status: "paused", mode: "output" });

  const records = Core.normalizeLoopRecords(Array.from({ length: Core.MAX_LOOP_RECORDS }, (_, i) => mk(i, ctl)));
  assert.equal(records.length, Core.MAX_LOOP_RECORDS);
  assert.equal(new Set(records.map((r) => r.id)).size, Core.MAX_LOOP_RECORDS);
  assert.equal(records[0].createdAt, worstCreatedAt);
  assert.equal(records[0].mechanism.length, 600);
  const payload = JSON.stringify({ version: 2, records, breaker });
  // Exact worst case measured: 12,422 chars/record * 1000 + 999 commas + 2 brackets + 149 wrapper/breaker chars.
  assert.equal(payload.length, 12423150);
  assert.ok(payload.length > 5000000, "the suggested 5,000,000 limit would still lose this legitimate payload");
  assert.ok(payload.length <= Core.MAX_STORAGE_CHARS);
  assert.equal(Core.isOversizedStorage(payload), false);
  const reloaded = Core.parseLoopStorage(payload);
  assert.equal(reloaded.recovered, false);
  assert.equal(reloaded.records.length, Core.MAX_LOOP_RECORDS);
  assert.deepEqual(reloaded.records, records);
  assert.deepEqual(reloaded.breaker, breaker);

  // Quote-escaped variant (2x expansion) must also round-trip.
  const quoted = Core.normalizeLoopRecords(Array.from({ length: Core.MAX_LOOP_RECORDS }, (_, i) => mk(i, '"')));
  assert.equal(quoted.length, Core.MAX_LOOP_RECORDS);
  const quotedPayload = JSON.stringify({ version: 2, records: quoted, breaker });
  assert.deepEqual(Core.parseLoopStorage(quotedPayload).records, quoted);

  // A truly hostile oversized payload is still rejected before parsing.
  const hostile = "[" + " ".repeat(Core.MAX_STORAGE_CHARS) + "]";
  assert.equal(Core.isOversizedStorage(hostile), true);
  const rejected = Core.parseLoopStorage(hostile);
  assert.equal(rejected.recovered, true);
  assert.equal(rejected.records.length, 0);
  const hostileValid = JSON.stringify({ version: 2, records, breaker }) + " ".repeat(Core.MAX_STORAGE_CHARS);
  assert.equal(Core.parseLoopStorage(hostileValid).recovered, true);
  assert.equal(Core.parseLoopStorage(hostileValid).records.length, 0);
});

test("review: addFeynmanRecord and addSessionLog cap their lists at the reload limits", () => {
  const now = new Date("2026-12-26T10:00:00Z");
  const records = Core.normalizeLoopRecords(Array.from({ length: Core.MAX_LOOP_RECORDS }, (_, i) => ({ ...GOOD_LOOP, id: "r" + i, date: "2026-12-20", inputMinutes: 1, outputMinutes: 2 })));
  assert.equal(records.length, Core.MAX_LOOP_RECORDS);
  const oldestId = records[records.length - 1].id;
  const added = Core.addFeynmanRecord(records, { ...GOOD_LOOP, inputMinutes: 3, outputMinutes: 9 }, now);
  assert.equal(added.ok, true);
  assert.equal(added.records.length, Core.MAX_LOOP_RECORDS);
  assert.equal(added.records[0].id, added.record.id);
  assert.equal(added.records.some((r) => r.id === oldestId), false);
  const rejected = Core.addFeynmanRecord(records, { ...GOOD_LOOP, outputMinutes: 0 }, now);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.records.length, Core.MAX_LOOP_RECORDS);

  const logs = Core.normalizeState({ logs: Array.from({ length: Core.MAX_LOGS }, (_, i) => ({ id: "l" + i, output: "o", prepMinutes: 1, practiceMinutes: 2 })) }).logs;
  assert.equal(logs.length, Core.MAX_LOGS);
  const oldestLog = logs[logs.length - 1].id;
  const addedLog = Core.addSessionLog(logs, { output: "新产出", prepMinutes: 1, practiceMinutes: 2 });
  assert.equal(addedLog.ok, true);
  assert.equal(addedLog.logs.length, Core.MAX_LOGS);
  assert.equal(addedLog.logs[0].id, addedLog.item.id);
  assert.equal(addedLog.logs.some((l) => l.id === oldestLog), false);
});

test("review: normalizeTimestamp rejects impossible calendar dates but keeps valid ISO timestamps", () => {
  const mk = (createdAt) => Core.normalizeState({ logs: [{ output: "o", prepMinutes: 1, practiceMinutes: 2, createdAt }] }).logs[0].createdAt;
  for (const bad of ["2026-02-31", "2026-04-31", "2025-02-29", "1900-02-29", "2026-02-31T00:00:00Z", "2026-06-31T12:00:00+08:00", "2026-13-01", "2026-00-10", "2026-01-00", "2026-04-31 10:00:00 GMT+0800"]) {
    assert.equal(mk(bad), "", bad + " must be cleared");
  }
  for (const good of ["2024-02-29", "2000-02-29", "2024-02-29T23:59:59.999Z", "2026-12-22", "2026-12-22T05:30:00Z", "2026-12-22T05:30:00.000+08:00", "2026-12-31", "2026-01-31T00:00"]) {
    assert.equal(mk(good), good, good + " must be kept");
  }
  const loop = (createdAt) => Core.normalizeLoopRecords([{ ...GOOD_LOOP, date: "2026-12-20", inputMinutes: 1, outputMinutes: 2, createdAt }])[0].createdAt;
  assert.equal(loop("2026-02-31T08:00:00Z"), "");
  assert.equal(loop("2024-02-29T08:00:00Z"), "2024-02-29T08:00:00Z");
  const added = Core.addSessionLog([], { output: "o", prepMinutes: 1, practiceMinutes: 2, createdAt: "2025-02-29" });
  assert.notEqual(added.item.createdAt, "2025-02-29");
  assert.match(added.item.createdAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("round40: formatLocalTimestamp shows stored UTC instants in local time", () => {
  assert.equal(typeof Core.formatLocalTimestamp, "function");
  const prev = process.env.TZ;
  try {
    process.env.TZ = "Asia/Shanghai";
    // 00:30 local on 2026-12-28 is 16:30 UTC on the previous day.
    assert.equal(Core.formatLocalTimestamp("2026-12-27T16:30:00.000Z"), "2026-12-28 00:30");
    assert.equal(Core.formatLocalTimestamp("2026-12-27T16:30:00+00:00"), "2026-12-28 00:30");
    assert.equal(Core.formatLocalTimestamp("2026-12-28T00:30:00+08:00"), "2026-12-28 00:30");
    // Zone-less and date-only values are already local wall time.
    assert.equal(Core.formatLocalTimestamp("2026-12-28T00:30:00"), "2026-12-28 00:30");
    assert.equal(Core.formatLocalTimestamp("2026-12-28"), "2026-12-28");
    assert.equal(Core.formatLocalTimestamp(""), "");
    process.env.TZ = "America/New_York";
    assert.equal(Core.formatLocalTimestamp("2026-12-28T03:15:00.000Z"), "2026-12-27 22:15");
  } finally {
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
  }
});

test("round40: mergeStoredStates keeps edits made by another tab", () => {
  assert.equal(typeof Core.mergeStoredStates, "function");
  const log = (id, output) => ({ id, output, prepMinutes: 1, practiceMinutes: 2, createdAt: "2026-12-22T05:00:00Z" });
  const base = Core.normalizeState({ goal: "旧目标", logs: [log("l1", "原有")] });
  const local = Core.normalizeState({ goal: "旧目标", logs: [log("lB", "B 新增"), log("l1", "原有")] });
  const stored = Core.normalizeState({ goal: "A 改的目标", checkedIds: ["q1"], logs: [log("lA", "A 新增"), log("l1", "原有")] });
  const merged = Core.mergeStoredStates(base, local, stored);
  assert.equal(merged.logs.map((l) => l.id).join(","), "lB,lA,l1");
  assert.equal(merged.goal, "A 改的目标", "unchanged local field takes the other tab's value");
  assert.equal(merged.checkedIds.join(","), "q1");

  // Local deletion is kept; local field edits win over the other tab.
  const localDel = Core.normalizeState({ goal: "B 改的目标", logs: [] });
  const mergedDel = Core.mergeStoredStates(base, localDel, stored);
  assert.equal(mergedDel.logs.map((l) => l.id).join(","), "lA");
  assert.equal(mergedDel.goal, "B 改的目标");

  // Other tab deleted l1: not resurrected.
  const storedNoL1 = Core.normalizeState({ logs: [log("lA", "A 新增")] });
  assert.equal(Core.mergeStoredStates(base, local, storedNoL1).logs.map((l) => l.id).join(","), "lB,lA");

  // Materials: union respects the 3-item cap and the duplicate-title gate.
  const mBase = Core.normalizeState({ materials: [{ id: "m1", title: "甲" }] });
  const mLocal = Core.normalizeState({ materials: [{ id: "m1", title: "甲" }, { id: "mB", title: "乙" }] });
  const mStored = Core.normalizeState({ materials: [{ id: "m1", title: "甲" }, { id: "mA", title: "丙" }] });
  assert.equal(Core.mergeStoredStates(mBase, mLocal, mStored).materials.map((m) => m.id).join(","), "m1,mA,mB");
  const mStoredDup = Core.normalizeState({ materials: [{ id: "m1", title: "甲" }, { id: "mA2", title: "乙" }] });
  assert.equal(Core.mergeStoredStates(mBase, mLocal, mStoredDup).materials.map((m) => m.title).join(","), "甲,乙");
});

test("round40: mergeLoopRecords keeps records added by another tab and honours deletions", () => {
  assert.equal(typeof Core.mergeLoopRecords, "function");
  const rec = (id) => ({ id });
  assert.equal(Core.mergeLoopRecords([rec("r1")], [rec("rB"), rec("r1")], [rec("rA"), rec("r1")]).map((r) => r.id).join(","), "rB,rA,r1");
  assert.equal(Core.mergeLoopRecords([rec("r1")], [], [rec("rA"), rec("r1")]).map((r) => r.id).join(","), "rA");
  assert.equal(Core.mergeLoopRecords([rec("r1")], [rec("r1")], []).length, 0, "other tab reset wins when local unchanged");
  const many = Array.from({ length: Core.MAX_LOOP_RECORDS }, (_, i) => rec("s" + i));
  assert.equal(Core.mergeLoopRecords([], [rec("n")], many).length, Core.MAX_LOOP_RECORDS);
});

test("round44: weekly Markdown export time is shown in local time, like the log export", () => {
  const prev = process.env.TZ;
  const stampLine = (md) => md.split("\n").find((l) => l.startsWith("- 导出时间："));
  try {
    process.env.TZ = "Asia/Shanghai";
    // Default stamp: generated at export time, must be local wall time without a trailing Z.
    const before = Date.now();
    const line = stampLine(Core.exportWeeklyMarkdown([], "2026-12-28"));
    const after = Date.now();
    assert.match(line, /^- 导出时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    const shown = new Date(line.slice("- 导出时间：".length).replace(" ", "T") + ":00").getTime();
    assert.ok(shown >= before - 60000 && shown <= after + 60000, "default stamp should be the current local time, got " + line);

    // Explicit UTC instants are converted to the viewer's local time.
    assert.equal(stampLine(Core.exportWeeklyMarkdown([], "2026-12-28", "2026-12-27T16:30:00.000Z")), "- 导出时间：2026-12-28 00:30");
    assert.equal(stampLine(Core.exportWeeklyMarkdown([], "2026-12-28", "2026-12-28T00:30:00+08:00")), "- 导出时间：2026-12-28 00:30");
    // Zone-less values are already local wall time.
    assert.equal(stampLine(Core.exportWeeklyMarkdown([], "2026-12-28", "2026-12-28T00:30:00")), "- 导出时间：2026-12-28 00:30");
    // Non-timestamp labels are kept as written.
    assert.equal(stampLine(Core.exportWeeklyMarkdown([], "2026-12-22", "x")), "- 导出时间：x");

    process.env.TZ = "America/New_York";
    assert.equal(stampLine(Core.exportWeeklyMarkdown([], "2026-12-28", "2026-12-28T03:15:00.000Z")), "- 导出时间：2026-12-27 22:15");
  } finally {
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
  }
});

test("round44: weekly Markdown export time is escaped like other inline values", () => {
  const md = Core.exportWeeklyMarkdown([], "2026-12-22", "<b>x</b> | `y`");
  const line = md.split("\n").find((l) => l.startsWith("- 导出时间："));
  assert.doesNotMatch(line, /<b>/);
  assert.ok(line.includes("\\|"), "pipe should be escaped: " + line);
  const multi = Core.exportWeeklyMarkdown([], "2026-12-22", "a\nb");
  assert.equal(multi.split("\n").filter((l) => l.startsWith("- 导出时间：")).length, 1);
  assert.ok(multi.split("\n").some((l) => l === "- 导出时间：a b"));
});
