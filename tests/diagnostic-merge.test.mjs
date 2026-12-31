import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.resolve(__dirname, "../index.html"), "utf8");

function loadCore() {
  const match = html.match(/<script id="core-logic">([\s\S]*?)<\/script>/);
  assert.ok(match, "core script missing");
  const sandbox = { URL, Date, Math, Number, String, Array, Object, Set, JSON };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(match[1], sandbox, { filename: "lnh-core.js" });
  return sandbox.LearnNotHoard;
}

const Core = loadCore();
const ids = (state) => Core.mergeStoredStates(
  Core.normalizeState({ checkedIds: state[0] }),
  Core.normalizeState({ checkedIds: state[1] }),
  Core.normalizeState({ checkedIds: state[2] })
).checkedIds.join(",");

test("concurrent diagnostic checks of different questions are both kept", () => {
  assert.equal(ids([[], ["q1"], ["q2"]]), "q1,q2");
});

test("a checkbox this tab did not change follows the other tab", () => {
  assert.equal(ids([["q1"], ["q1"], ["q1", "q3"]]), "q1,q3");
  assert.equal(ids([["q1", "q2"], ["q1", "q2"], ["q2"]]), "q2");
});

test("a checkbox this tab changed keeps this tab's choice", () => {
  assert.equal(ids([["q1"], [], ["q1", "q2"]]), "q2");
  assert.equal(ids([[], ["q4"], []]), "q4");
});

test("clearing diagnostics removes checks this tab knew, and keeps a check the other tab added afterwards", () => {
  assert.equal(ids([["q1", "q2"], [], ["q1", "q2"]]), "");
  assert.equal(ids([["q1"], [], ["q1", "q5"]]), "q5");
});

test("the same checkbox changed by both tabs keeps this tab's later choice", () => {
  assert.equal(ids([["q1"], [], []]), "");
  assert.equal(ids([[], ["q1"], []]), "q1");
});
