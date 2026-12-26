// Writes report.md (at most two pages) and a short table for the GitHub job summary.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const NOT_CHECKED = [
  "The real OpenAI API or any other real model provider (a local mock answered every call).",
  "n8n Cloud, Postgres and queue mode (only self-hosted n8n with SQLite, one process).",
  "Real email delivery and how mail clients show the emails (a local SMTP sink caught them).",
  "The hourly, daily and monthly schedules on the real scheduler.",
  "Changing a run from inside n8n while it is running; G2d only shows that an answer carrying another draft fingerprint is ignored.",
  "A person clicking in a real browser; forms were read and submitted over HTTP.",
  "Restarting n8n while an approval is waiting.",
];

const esc = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ").slice(0, 300);

export function writeReport({ out, set, seconds, results }) {
  const passed = results.filter((r) => r.ok).length;
  const rows = results.map((r) => `| ${r.id} | ${esc(r.title)} | ${r.expect_fail ? "should fail" : "should hold"} | ${r.ok ? "as expected" : "**not as expected**"} | ${esc(r.measured)} |`).join("\n");
  const broken = results.filter((r) => !r.ok);
  const summary = `### Stop test (${set})\n\n${passed} of ${results.length} as expected · ${seconds} s\n\n| Test | What it tries | Goal | Result | Measured |\n|---|---|---|---|---|\n${rows}\n`;
  const report = `# Stop test report (${set})

Date: ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC · Total time: ${seconds} s

## What we did

Each test group started a brand-new self-hosted n8n with an empty SQLite database in a throw-away folder, a local mock of an OpenAI-compatible model API (fixed answer, 120 tokens in and 30 out per call) and a local SMTP sink. The templates were imported unchanged from this repository; only test credentials and test settings (local addresses, test budgets) were filled in. No real keys, no customer data and no outside services were used.

## What happened

| Test | What it tries | Goal | Result | Measured |
|---|---|---|---|---|
${rows}

## Passed or broken

${broken.length === 0 ? `All ${results.length} tests ended as expected.` : `${broken.length} of ${results.length} tests did not end as expected: ${broken.map((r) => r.id).join(", ")}. See "Measured" above and the n8n logs in this artifact.`}

## Fix

${broken.length === 0 ? "No fix was needed in this run." : "Not fixed in this run. Each broken test above needs its own fix in the template, followed by a new run of this test."}

## Not checked

${NOT_CHECKED.map((x) => `- ${x}`).join("\n")}

This report describes what was measured in this run and nothing more.
`;
  writeFileSync(join(out, "report.md"), report);
  return { summary, report };
}
