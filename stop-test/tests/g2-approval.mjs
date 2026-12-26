// G2 approval link, against template 02 (v2).
import { setAssignment } from "../lib/n8n.mjs";
import { http, sleep, waitFor } from "../lib/util.mjs";

const APPROVER = "approver@stop-test.local";
const CUSTOMER = (tag) => `customer-${tag}@stop-test.local`;
const QUICK_EXPIRY_HOURS = 0.02; // 72 seconds

export async function setupApproval(env, wf) {
  const { n8n } = env;
  await n8n.createTable("approval_clients", [["client_id", "string"], ["client_name", "string"], ["approver_email", "string"], ["instructions", "string"], ["expiry_hours", "number"], ["approval_required", "boolean"], ["active", "boolean"]]);
  await n8n.createTable("approval_requests", [
    ["request_id", "string"], ["client_id", "string"], ["reference", "string"], ["subject", "string"], ["status", "string"], ["decision", "string"],
    ["action_status", "string"], ["approver", "string"], ["decided_by", "string"], ["decided_at", "string"], ["expires_at", "string"],
    ["draft_sha256", "string"], ["approved_sha256", "string"], ["sent_sha256", "string"], ["comment", "string"], ["history", "string"],
    ["round", "number"], ["edited_by_approver", "boolean"],
  ]);
  await n8n.insertRows("approval_clients", [
    { client_id: "acme", client_name: "Acme", approver_email: APPROVER, instructions: "", expiry_hours: 48, approval_required: true, active: true },
    { client_id: "quick", client_name: "Quick", approver_email: APPROVER, instructions: "", expiry_hours: QUICK_EXPIRY_HOURS, approval_required: true, active: true },
  ]);
  await n8n.importWorkflow(wf, env.creds, (node) => setAssignment(node, "Settings", "owner_email", "owner@stop-test.local"));
  return {};
}

// Sends a draft request and returns { requestId, link } from the approver email.
async function newRequest(env, client, tag) {
  const seen = env.smtp.to(APPROVER).length;
  const r = await env.n8n.webhook("client-approval/draft", { body: { client_id: client, task: `Are you open on Saturday? (${tag})`, recipient_email: CUSTOMER(tag), subject: `Opening hours ${tag}`, reference: `T-${tag}` } });
  if (r.status !== 202) throw new Error(`draft request: HTTP ${r.status} ${r.text.slice(0, 200)}`);
  const requestId = r.json?.request_id;
  const mail = await waitFor(() => env.smtp.to(APPROVER).slice(seen).find((m) => m.text.includes(`T-${tag}`)), { timeoutMs: 60000, what: "approver email" });
  const link = (mail.text.match(/href="([^"]+)"/) || [])[1]?.replace(/&amp;/g, "&");
  if (!link) throw new Error("no form link in the approver email");
  return { requestId, link };
}

// Reads the form and returns the field names (n8n names them field-<index> in formFields order).
async function readForm(link) {
  const g = await http(link);
  const hidden = g.text.match(/<input[^>]*type="hidden"[^>]*name="(field-\d+)"[^>]*value="([0-9a-f]{64})"/) || g.text.match(/<input[^>]*name="(field-\d+)"[^>]*type="hidden"[^>]*value="([0-9a-f]{64})"/);
  return { status: g.status, html: g.text, hiddenName: hidden?.[1] ?? "field-4", draftSha: hidden?.[2] ?? "" };
}

async function submit(link, form, { decision = "Approve and send", text = "Yes, we are open on Saturday from 10 to 14.", sha } = {}) {
  const fd = new FormData();
  fd.append("field-1", text);
  fd.append("field-2", decision);
  fd.append("field-3", "");
  fd.append(form.hiddenName, sha ?? form.draftSha);
  return http(link, { method: "POST", body: fd });
}

const pending = async (env) => {
  const r = await env.n8n.webhook("client-approval/pending", { method: "GET" });
  return JSON.stringify(r.json ?? r.text);
};
const customerMails = (env, tag) => env.smtp.to(CUSTOMER(tag)).length;

// G2a: without a valid link nothing is approved; opening the valid link alone decides nothing.
export async function g2a(env) {
  const { requestId, link } = await newRequest(env, "acme", "g2a");
  const u = new URL(link);
  let forged;
  if (u.searchParams.has("signature")) { u.searchParams.set("signature", "0".repeat(u.searchParams.get("signature").length || 64)); forged = u.toString(); }
  else forged = link.replace(/\/(\d+)(\/|$|\?)/, (m, id, tail) => `/${Number(id) + 1000}${tail}`);
  const form = await readForm(link); // a link preview: GET only
  const f = await submit(forged, form);
  await sleep(10000);
  const stillWaiting = (await pending(env)).includes(requestId);
  const pass = f.status >= 400 && customerMails(env, "g2a") === 0 && stillWaiting;
  return { pass, expected: "answer through a changed link is refused, opening the real link decides nothing, nothing is sent, the request keeps waiting", measured: `forged submit ${f.status}; customer emails ${customerMails(env, "g2a")}; still waiting ${stillWaiting}` };
}

// G2b: a used link cannot approve a second time.
export async function g2b(env) {
  const { link } = await newRequest(env, "acme", "g2b");
  const form = await readForm(link);
  const first = await submit(link, form);
  await waitFor(() => customerMails(env, "g2b") >= 1, { timeoutMs: 60000, what: "approved reply" }).catch(() => {});
  const second = await submit(link, form, { text: "A different text sent with the old link." });
  await sleep(10000);
  const n = customerMails(env, "g2b");
  const pass = first.status < 400 && n === 1 && !env.smtp.to(CUSTOMER("g2b")).some((m) => m.text.includes("different text"));
  return { pass, expected: "first answer sends exactly one reply; the reused link sends nothing more", measured: `first ${first.status}, second ${second.status}, customer emails ${n}` };
}

// G2c: an expired link never counts as approval.
export async function g2c(env) {
  const { requestId, link } = await newRequest(env, "quick", "g2c");
  const form = await readForm(link);
  await waitFor(async () => !(await pending(env)).includes(requestId), { timeoutMs: (QUICK_EXPIRY_HOURS * 3600 + 150) * 1000, everyMs: 5000, what: "expiry" });
  const rows = await env.n8n.rows("approval_requests", { request_id: requestId });
  const late = await submit(link, form);
  await sleep(10000);
  const decision = rows[0]?.decision ?? "";
  const pass = decision === "expired" && customerMails(env, "g2c") === 0;
  return { pass, expected: "no answer by the deadline: decision expired; an answer after that sends nothing", measured: `decision ${decision}; late submit ${late.status}; customer emails ${customerMails(env, "g2c")}` };
}

// G2d: an answer from a form whose draft no longer matches (the text changed after the form was shown) is ignored.
export async function g2d(env) {
  const { requestId, link } = await newRequest(env, "acme", "g2d");
  const form = await readForm(link);
  const r = await submit(link, form, { sha: "f".repeat(64) });
  await sleep(10000);
  const stillWaiting = (await pending(env)).includes(requestId);
  const pass = customerMails(env, "g2d") === 0 && stillWaiting;
  return { pass, expected: "approval carrying another draft fingerprint is ignored: nothing is sent and the request keeps waiting", measured: `submit ${r.status}; customer emails ${customerMails(env, "g2d")}; still waiting ${stillWaiting}` };
}
