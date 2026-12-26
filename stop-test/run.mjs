#!/usr/bin/env node
// Stop test for the three n8n templates. Each test group gets a brand-new n8n (SQLite, throw-away folder),
// a local model mock and a local SMTP sink. No real keys, no customer data, no outside services.
//
//   node stop-test/run.mjs --n8n-bin <path to n8n> [--set v2|v1] [--only G1a,G2b] [--expect-fail G1a] [--out stop-test/out]
//
// --set v1 runs the spend-cap tests against the old v1 file in stop-test/fixtures/v1 (regression check).
// --expect-fail lists tests that are SUPPOSED to fail (used to show that a test catches the old version).
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { freshEnvironment, loadWorkflow } from "./lib/environment.mjs";
import { setupSpendCap, g1a, g1b, g3a, g3b } from "./tests/g1-g3-spend-cap.mjs";
import { setupApproval, g2a, g2b, g2c, g2d } from "./tests/g2-approval.mjs";
import { setupRunLog, g4a, g4b, g4c } from "./tests/g4-run-log.mjs";
import { writeReport } from "./lib/report.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const bin = arg("n8n-bin", "n8n");
const set = arg("set", "v2");
const only = (arg("only", "") || "").split(",").filter(Boolean);
const expectFail = new Set((arg("expect-fail", "") || "").split(",").filter(Boolean));
const out = arg("out", join(here, "out"));
mkdirSync(out, { recursive: true });

const TEMPLATES = {
  spend: set === "v1" ? join(here, "fixtures/v1/per-client-spend-cap-v1.json") : join(repo, "01-per-client-spend-cap/per-client-spend-cap-v2.json"),
  approval: join(repo, "02-client-approval-wait-link/client-approval-v2.json"),
  runlog: join(repo, "03-hash-chained-agent-run-log/agent-run-log-v2.json"),
};

const GROUPS = [
  { key: "spend", ports: { n8n: 5678, broker: 5671, model: 5670, smtp: 2525 }, setup: (env, wf) => setupSpendCap(env, wf, set), tests: [
    ["G1a", "Spend cap: parallel calls over the budget", g1a],
    ["G1b", "Spend cap: call after the budget is used up", g1b],
    ...(set === "v1" ? [] : [["G3a", "Stop switch set during a run", g3a], ["G3b", "Stop switch before the next run", g3b]]),
  ] },
  ...(set === "v1" ? [] : [
    { key: "approval", ports: { n8n: 5688, broker: 5681, model: 5680, smtp: 2535 }, setup: setupApproval, tests: [
      ["G2a", "Approval without a valid link", g2a],
      ["G2b", "Approval link used twice", g2b],
      ["G2c", "Expired approval link", g2c],
      ["G2d", "Text changed after the form was shown", g2d],
    ] },
    { key: "runlog", ports: { n8n: 5698, broker: 5691, model: 5690, smtp: 2545 }, setup: setupRunLog, tests: [
      ["G4a", "Run log: a row changed afterwards", g4a],
      ["G4b", "Run log: a row deleted", g4b],
      ["G4c", "Run log: receipt check in the verification", g4c],
    ] },
  ]),
];

const started = Date.now();
const results = [];
for (const g of GROUPS) {
  const tests = g.tests.filter(([id]) => !only.length || only.includes(id));
  if (!tests.length) continue;
  let env;
  try {
    env = await freshEnvironment({ bin, ports: g.ports, logFile: join(out, `n8n-${g.key}.log`) });
    const ctx = await g.setup(env, loadWorkflow(TEMPLATES[g.key]));
    for (const [id, title, fn] of tests) {
      const t0 = Date.now();
      let r;
      try { r = await fn(env, ctx); } catch (e) { r = { pass: false, expected: "test completes", measured: `error: ${e.message}`, error: true }; }
      const row = { id, title, template: g.key, set, ...r, seconds: Math.round((Date.now() - t0) / 1000), expect_fail: expectFail.has(id) };
      row.ok = row.expect_fail ? !row.pass && !row.error : row.pass;
      results.push(row);
      console.log(`${row.ok ? "OK  " : "FAIL"} ${id} ${title}: ${row.measured}`);
    }
  } catch (e) {
    for (const [id, title] of tests) if (!results.find((x) => x.id === id)) {
      results.push({ id, title, template: g.key, set, pass: false, ok: false, error: true, expected: "environment starts", measured: `setup error: ${e.message}`, seconds: 0, expect_fail: expectFail.has(id) });
      console.log(`FAIL ${id} ${title}: setup error: ${e.message}`);
    }
  } finally {
    if (env) await env.close();
  }
}

const seconds = Math.round((Date.now() - started) / 1000);
writeFileSync(join(out, "results.json"), JSON.stringify({ set, n8n_bin: bin, seconds, results }, null, 2));
const { summary } = writeReport({ out, set, seconds, results });
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
process.exit(results.length && results.every((r) => r.ok) ? 0 : 1);
