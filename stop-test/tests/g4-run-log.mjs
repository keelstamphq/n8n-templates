// G4 hash-chained run log, against template 03 (v2).
import { sleep } from "../lib/util.mjs";

export async function setupRunLog(env, wf) {
  const { n8n } = env;
  await n8n.createTable("agent_run_log", [
    ["client_id", "string"], ["run_id", "string"], ["logged_at", "string"], ["model", "string"], ["outcome", "string"], ["prompt_sha256", "string"],
    ["answer_sha256", "string"], ["error", "string"], ["prompt_text", "string"], ["answer_text", "string"], ["prev_hash", "string"], ["entry_hash", "string"],
    ["seq", "number"], ["model_calls", "number"], ["tool_calls", "number"],
  ]);
  await n8n.createTable("agent_run_anchors", [["anchored_at", "string"], ["client_id", "string"], ["last_hash", "string"], ["entries", "number"], ["last_seq", "number"]]);
  await n8n.importWorkflow(wf, env.creds);
  return {};
}

async function runs(env, client, n) {
  const receipts = [];
  for (let i = 0; i < n; i++) {
    const r = await env.n8n.webhook("agent-run-log/run", { body: { client_id: client, prompt: `What is ${i + 2} times 7?` } });
    if (r.status !== 200) throw new Error(`run ${i + 1} for ${client}: HTTP ${r.status} ${r.text.slice(0, 200)}`);
    receipts.push(r.json?.receipt ?? r.json);
  }
  return receipts;
}
const verify = async (env, client, extra = "") => (await env.n8n.webhook("agent-run-log/verify", { method: "GET", query: `?client_id=${client}${extra}` })).json ?? {};

// G4a: a row changed afterwards is found, at the right place; changing it back is intact again.
export async function g4a(env) {
  await runs(env, "acme", 3);
  const v0 = await verify(env, "acme");
  const row = (await env.n8n.rows("agent_run_log", { client_id: "acme", seq: 2 }))[0];
  await env.n8n.updateRows("agent_run_log", { client_id: "acme", seq: 2 }, { outcome: row.outcome === "ok" ? "error" : "ok" });
  const v1 = await verify(env, "acme");
  await env.n8n.updateRows("agent_run_log", { client_id: "acme", seq: 2 }, { outcome: row.outcome });
  const v2 = await verify(env, "acme");
  const pass = v0.status === "intact" && v0.entries === 3 && v1.status === "broken" && Number(v1.first_problem?.seq) === 2 && v2.status === "intact";
  return { pass, expected: "intact -> broken with the first problem at seq 2 -> intact after changing it back", measured: `${v0.status}/${v0.entries} -> ${v1.status} at seq ${v1.first_problem?.seq} (${v1.first_problem?.problem ?? ""}) -> ${v2.status}` };
}

// G4b: a deleted row is found.
export async function g4b(env) {
  await runs(env, "beta", 3);
  await env.n8n.deleteRows("agent_run_log", { client_id: "beta", seq: 2 });
  const v = await verify(env, "beta");
  const pass = v.status === "broken" && Number(v.first_problem?.seq) >= 2;
  return { pass, expected: "status broken after deleting entry 2", measured: `${v.status}: ${v.first_problem?.problem ?? "no problem reported"}` };
}

// G4c: the verification checks a receipt: the real one is found, a changed one is not.
export async function g4c(env) {
  const [r] = await runs(env, "gamma", 1);
  await sleep(500);
  const ok = await verify(env, "gamma", `&seq=${r.seq}&entry_hash=${r.entry_hash}`);
  const bad = await verify(env, "gamma", `&seq=${r.seq}&entry_hash=${"0".repeat(64)}`);
  const pass = ok.receipt?.found === true && ok.receipt?.chain_intact === true && bad.receipt?.found === false;
  return { pass, expected: "receipt found and chain intact; a receipt with another hash is not found", measured: `real ${JSON.stringify(ok.receipt)}; changed ${JSON.stringify(bad.receipt)}` };
}
