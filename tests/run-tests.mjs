import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Discover all test files so newly added tests are not left out.
const dir = path.dirname(fileURLToPath(import.meta.url));
const files = fs.readdirSync(dir)
  .filter((name) => name.endsWith(".test.mjs"))
  .sort()
  .map((name) => path.join(dir, name));

const args = process.argv.slice(2);
const strict = args.includes("--strict");
const result = spawnSync(process.execPath, ["--test", ...args.filter((arg) => arg !== "--strict"), ...files], {
  stdio: "inherit",
  env: { ...process.env, ...(strict ? { LNH_STRICT_TESTS: "1" } : {}) }
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
