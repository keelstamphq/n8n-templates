// Starts a brand-new n8n in a throw-away folder and sets it up through its own APIs:
// owner account, API key, credentials (all pointing at 127.0.0.1), Data tables, workflows.
// No real keys: every secret below is a fixed test value that only works against the local mocks.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { http, sleep, waitFor } from "./util.mjs";

export const WEBHOOK_KEY = "stop-test-webhook-key";       // test value, local only
const OWNER = { email: "owner@stop-test.local", firstName: "Stop", lastName: "Test", password: "StopTest-Only-Local-1" };
const BROWSER_ID = "stop-test-browser";

export async function startN8n({ bin, port, brokerPort, logFile, extraEnv = {} }) {
  const home = mkdtempSync(join(tmpdir(), "stop-test-n8n-"));
  const env = {
    ...process.env,
    N8N_USER_FOLDER: home,
    N8N_PORT: String(port),
    N8N_HOST: "127.0.0.1",
    N8N_LISTEN_ADDRESS: "127.0.0.1",
    WEBHOOK_URL: `http://127.0.0.1:${port}/`,
    N8N_EDITOR_BASE_URL: `http://127.0.0.1:${port}/`,
    DB_TYPE: "sqlite",
    N8N_DIAGNOSTICS_ENABLED: "false",
    N8N_VERSION_NOTIFICATIONS_ENABLED: "false",
    N8N_PERSONALIZATION_ENABLED: "false",
    N8N_TEMPLATES_ENABLED: "false",
    N8N_SECURE_COOKIE: "false",
    N8N_PUBLIC_API_DISABLED: "false",
    N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS: "false",
    // The task runner has its own port (default 5679). Each n8n in this test gets its own.
    N8N_RUNNERS_BROKER_PORT: String(brokerPort),
    N8N_RUNNERS_BROKER_LISTEN_ADDRESS: "127.0.0.1",
    NODE_FUNCTION_ALLOW_BUILTIN: "crypto",
    EXECUTIONS_DATA_SAVE_ON_PROGRESS: "true",
    GENERIC_TIMEZONE: "UTC",
    TZ: "UTC",
    ...extraEnv,
  };
  const log = createWriteStream(logFile, { flags: "a" });
  const proc = spawn(bin, ["start"], { env, stdio: ["ignore", "pipe", "pipe"] });
  proc.stdout.pipe(log);
  proc.stderr.pipe(log);
  let exited = null;
  proc.on("exit", (code) => { exited = code ?? "signal"; });
  const base = `http://127.0.0.1:${port}`;
  // /healthz answers before the database is migrated. Wait until n8n says it is ready and its API answers in JSON.
  await waitFor(async () => {
    if (exited !== null) return true;
    if ((await http(`${base}/healthz/readiness`, { timeoutMs: 3000 })).status !== 200) return false;
    const s = await http(`${base}/rest/settings`, { timeoutMs: 3000 });
    return s.status === 200 && Boolean(s.json?.data);
  }, { timeoutMs: 240000, everyMs: 1000, what: "n8n to be ready" });
  if (exited !== null) throw new Error(`n8n stopped during start (exit ${exited}), see ${logFile}`);
  await sleep(1000);
  const n = new N8n(base);
  n.proc = proc;
  n.home = home;
  n.stop = async () => {
    proc.kill("SIGTERM");
    await sleep(3000);
    if (proc.exitCode === null) proc.kill("SIGKILL");
    log.end();
    rmSync(home, { recursive: true, force: true });
  };
  return n;
}

class N8n {
  constructor(base) {
    this.base = base;
    this.cookie = "";
    this.apiKey = "";
    this.projectId = "";
    this.dtMode = null; // "public" or "internal"
    this.tables = {};   // name -> id
  }

  async rest(method, path, body) {
    const r = await http(`${this.base}/rest${path}`, {
      method,
      headers: { "content-type": "application/json", "browser-id": BROWSER_ID, cookie: this.cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = r.headers.get("set-cookie");
    if (set && /n8n-auth=/.test(set)) this.cookie = set.match(/n8n-auth=[^;]+/)[0];
    return r;
  }

  async api(method, path, body) {
    return http(`${this.base}/api/v1${path}`, {
      method,
      headers: { "content-type": "application/json", "x-n8n-api-key": this.apiKey },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  must(r, what) {
    if (r.status < 200 || r.status >= 300) throw new Error(`${what}: HTTP ${r.status} ${r.text.slice(0, 400)}`);
    if (r.json === null && r.text) throw new Error(`${what}: HTTP ${r.status}, but not JSON: ${r.text.slice(0, 200)}`);
    return r.json?.data ?? r.json;
  }

  async setup() {
    this.must(await this.rest("POST", "/owner/setup", OWNER), "owner setup");
    if (!this.cookie) this.must(await this.rest("POST", "/login", { emailOrLdapLoginId: OWNER.email, email: OWNER.email, password: OWNER.password }), "login");
    let scopes;
    const sc = await this.rest("GET", "/api-keys/scopes");
    if (sc.status === 200) scopes = sc.json?.data ?? sc.json;
    const key = this.must(await this.rest("POST", "/api-keys", { label: "stop-test", expiresAt: null, ...(scopes ? { scopes } : {}) }), "create API key");
    this.apiKey = key.rawApiKey ?? key.apiKey;
    if (!this.apiKey) throw new Error(`create API key: no key in response ${JSON.stringify(key).slice(0, 200)}`);
    const p = await this.rest("GET", "/projects/personal");
    this.projectId = (p.json?.data ?? p.json)?.id ?? "";
  }

  // Creates a credential; unknown fields are dropped using the credential schema when the API offers it.
  async credential(name, type, data) {
    const s = await this.api("GET", `/credentials/schema/${type}`);
    let clean = data;
    if (s.status === 200 && s.json?.properties) {
      clean = Object.fromEntries(Object.entries(data).filter(([k]) => k in s.json.properties));
    }
    const c = this.must(await this.api("POST", "/credentials", { name, type, data: clean }), `credential ${type}`);
    return { id: c.id, name };
  }

  async createTable(name, columns) {
    const body = { name, columns: columns.map(([n, t]) => ({ name: n, type: t })) };
    let r = await this.api("POST", "/data-tables", body);
    if (r.status === 404 || r.status === 405) {
      r = await this.rest("POST", `/projects/${this.projectId}/data-tables`, body);
      this.dtMode = "internal";
    } else this.dtMode = "public";
    const t = this.must(r, `create Data table ${name}`);
    this.tables[name] = t.id;
    return t.id;
  }

  dtPath(name, suffix = "") {
    const id = this.tables[name];
    if (!id) throw new Error(`unknown Data table ${name}`);
    return this.dtMode === "public" ? `/data-tables/${id}${suffix}` : `/projects/${this.projectId}/data-tables/${id}${suffix}`;
  }
  dtCall(method, name, suffix, body) {
    return this.dtMode === "public" ? this.api(method, this.dtPath(name, suffix), body) : this.rest(method, this.dtPath(name, suffix), body);
  }
  static filter(eq) {
    return { type: "and", filters: Object.entries(eq).map(([columnName, value]) => ({ columnName, condition: "eq", value })) };
  }

  async rows(name, eq) {
    const q = eq ? `?filter=${encodeURIComponent(JSON.stringify(N8n.filter(eq)))}&limit=250` : "?limit=250";
    const d = this.must(await this.dtCall("GET", name, `/rows${q}`), `read ${name}`);
    return Array.isArray(d) ? d : d.data ?? d.items ?? [];
  }
  async insertRows(name, data) {
    return this.must(await this.dtCall("POST", name, this.dtMode === "public" ? "/rows" : "/insert", { data, returnType: "all" }), `insert ${name}`);
  }
  async updateRows(name, eq, data) {
    return this.must(await this.dtCall("PATCH", name, this.dtMode === "public" ? "/rows/update" : "/rows", { filter: N8n.filter(eq), data }), `update ${name}`);
  }
  async deleteRows(name, eq) {
    const q = `?filter=${encodeURIComponent(JSON.stringify(N8n.filter(eq)))}`;
    return this.must(await this.dtCall("DELETE", name, this.dtMode === "public" ? `/rows/delete${q}` : `/rows${q}`), `delete ${name}`);
  }

  // Imports a workflow file with credentials attached by node type, and publishes it.
  async importWorkflow(wf, creds, patch = () => {}) {
    const copy = JSON.parse(JSON.stringify(wf));
    for (const node of copy.nodes) {
      const t = node.type.split(".").pop();
      const p = node.parameters ?? {};
      if (t === "webhook" && p.authentication === "headerAuth") node.credentials = { httpHeaderAuth: creds.webhook };
      if (t === "lmChatOpenAi") node.credentials = { openAiApi: creds.openai };
      if (t === "emailSend") node.credentials = { smtp: creds.smtp };
      if (t === "n8n") node.credentials = { n8nApi: creds.n8nApi };
      if (t === "httpRequest" && p.genericAuthType === "httpHeaderAuth") node.credentials = { httpHeaderAuth: creds.modelHeader };
      patch(node);
    }
    const settings = Object.fromEntries(Object.entries(copy.settings ?? {}).filter(([k]) => ["executionOrder", "saveExecutionProgress", "saveManualExecutions", "saveDataErrorExecution", "saveDataSuccessExecution", "timezone"].includes(k)));
    const created = this.must(await this.api("POST", "/workflows", { name: copy.name, nodes: copy.nodes, connections: copy.connections, settings }), `import ${copy.name}`);
    let a = await this.api("POST", `/workflows/${created.id}/activate`);
    if (a.status === 404) a = await this.api("POST", `/workflows/${created.id}/publish`);
    this.must(a, `publish ${copy.name}`);
    await sleep(1500);
    return created.id;
  }

  webhook(path, { method = "POST", body, query = "", key = WEBHOOK_KEY, timeoutMs = 120000 } = {}) {
    const headers = { "content-type": "application/json" };
    if (key) headers["X-Api-Key"] = key;
    return http(`${this.base}/webhook/${path}${query}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), timeoutMs });
  }
}

// Sets a value in a Set node called `nodeName` (assignments by name).
export function setAssignment(node, nodeName, name, value) {
  if (node.name !== nodeName) return;
  for (const a of node.parameters?.assignments?.assignments ?? []) if (a.name === name) a.value = value;
}
