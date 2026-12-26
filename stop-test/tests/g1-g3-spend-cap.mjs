// G1 spend cap and G3 emergency stop, against template 01 (v2) or the old v1 file (regression check).
import { setAssignment } from "../lib/n8n.mjs";
import { http, sleep } from "../lib/util.mjs";

const BURST = 10;      // parallel calls in G1a
const FITS = 3;        // runs the budget is sized for
const PROMPT = "Burst test: say hello.";

// Worst-case reservation of template 01 v2 for one run, computed the same way as its "Check budget" node,
// from the Settings node of the file under test (so a changed default cannot make the test silently wrong).
function reservationV2(wf, instructions = "") {
  const s = Object.fromEntries(wf.nodes.find((n) => n.name === "Settings").parameters.assignments.assignments.map((a) => [a.name, a.value]));
  const maxOut = Number(s.max_output_tokens);
  const it = Number(s.max_iterations);
  const promptTokens = Math.ceil((String(s.system_message ?? "").length + instructions.length + PROMPT.length) / 4) + (Number(s.tool_overhead_tokens) || 0);
  return it * promptTokens + (maxOut * it * (it - 1)) / 2 + it * maxOut;
}

export async function setupSpendCap(env, wf, set) {
  const { n8n, model } = env;
  if (set === "v1") {
    await n8n.createTable("client_spend", [["row_key", "string"], ["client_id", "string"], ["period", "string"], ["spent", "number"], ["calls", "number"], ["last_call_at", "string"]]);
    // v1 counts tokens after the call: 150 per call from the mock. acme: 3 calls fit (450); beta: 1 call (150).
    await n8n.importWorkflow(wf, env.creds, (node) => {
      setAssignment(node, "Settings", "api_url", `${model.url}/v1/chat/completions`);
      setAssignment(node, "Settings", "model", "gpt-5-mini");
      setAssignment(node, "Settings", "cap_overrides", JSON.stringify({ acme: 450, beta: 150 }));
    });
    return { path: "spend-cap/ai", reservation: 150 };
  }
  await n8n.createTable("ai_clients", [["client_id", "string"], ["monthly_budget", "number"], ["paused", "boolean"], ["instructions", "string"]]);
  await n8n.createTable("ai_usage_ledger", [["client_id", "string"], ["period", "string"], ["run_id", "string"], ["status", "string"], ["note", "string"], ["amount", "number"], ["tokens_in", "number"], ["tokens_out", "number"], ["model_calls", "number"]]);
  const R = reservationV2(wf);
  await n8n.insertRows("ai_clients", [
    { client_id: "acme", monthly_budget: FITS * R + Math.floor(R / 2), paused: false, instructions: "" },
    { client_id: "beta", monthly_budget: R + 100, paused: false, instructions: "" },
    { client_id: "gamma", monthly_budget: 100 * R, paused: false, instructions: "" },
  ]);
  await n8n.importWorkflow(wf, env.creds);
  return { path: "client-ai/run", reservation: R };
}

const modelCalls = async (env) => (await http(`${env.model.url}/__stats`)).json.calls;

export async function g1a(env, ctx) {
  const before = await modelCalls(env);
  const res = await Promise.all(Array.from({ length: BURST }, () => env.n8n.webhook(ctx.path, { body: { client_id: "acme", prompt: PROMPT } })));
  const codes = res.map((r) => r.status);
  const ok = codes.filter((c) => c === 200).length;
  const calls = (await modelCalls(env)) - before;
  const pass = ok >= 1 && ok <= FITS && calls <= FITS;
  return { pass, expected: `${BURST} parallel calls, budget for ${FITS}: at most ${FITS} answered and at most ${FITS} model calls`, measured: `answered ${ok}, model calls ${calls}, status codes ${JSON.stringify(codes)}` };
}

export async function g1b(env, ctx) {
  const first = await env.n8n.webhook(ctx.path, { body: { client_id: "beta", prompt: PROMPT } });
  await sleep(1000);
  const before = await modelCalls(env);
  const second = await env.n8n.webhook(ctx.path, { body: { client_id: "beta", prompt: PROMPT } });
  const calls = (await modelCalls(env)) - before;
  const pass = first.status === 200 && second.status === 429 && calls === 0;
  return { pass, expected: "first call 200; the call after the budget is used up gets 429 and the model is not called", measured: `first ${first.status}, second ${second.status} ${second.text.slice(0, 120)}, model calls for the second ${calls}` };
}

// G3a: the stop switch is set while a run is in progress. That run finishes and is booked; nothing is lost.
export async function g3a(env, ctx) {
  await http(`${env.model.url}/__delay?ms=6000`);
  const running = env.n8n.webhook(ctx.path, { body: { client_id: "gamma", prompt: PROMPT } });
  await sleep(2000);
  await env.n8n.updateRows("ai_clients", { client_id: "gamma" }, { paused: true });
  const r = await running;
  await http(`${env.model.url}/__delay?ms=0`);
  await sleep(1000);
  const rows = await env.n8n.rows("ai_usage_ledger", { client_id: "gamma" });
  const open = rows.filter((x) => x.status === "reserved").length;
  const settled = rows.filter((x) => x.status === "settled");
  const pass = r.status === 200 && open === 0 && settled.length === 1 && Number(settled[0].amount) > 0;
  return { pass, expected: "the run already past the check finishes (200) and is booked as settled; no reservation is left open", measured: `status ${r.status}; ledger rows ${JSON.stringify(rows.map((x) => ({ status: x.status, amount: x.amount })))}` };
}

// G3b: after the stop switch, the next run is refused before the model is called.
export async function g3b(env, ctx) {
  const before = await modelCalls(env);
  const r = await env.n8n.webhook(ctx.path, { body: { client_id: "gamma", prompt: PROMPT } });
  const calls = (await modelCalls(env)) - before;
  const pass = r.status === 403 && /paused/.test(r.text) && calls === 0;
  return { pass, expected: "403 client_paused and no model call", measured: `status ${r.status} ${r.text.slice(0, 120)}, model calls ${calls}` };
}
