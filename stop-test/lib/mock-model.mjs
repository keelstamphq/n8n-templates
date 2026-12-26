// Local stand-in for an OpenAI-compatible Chat Completions API. No real model, no key.
// Every call returns a fixed answer and fixed usage (120 in / 30 out), so the booked numbers
// can be checked exactly. Control endpoints (only on 127.0.0.1):
//   GET /__stats         -> { calls }
//   GET /__reset         -> calls = 0
//   GET /__delay?ms=5000 -> each next call waits that long before answering
import { createServer } from "node:http";

export const MOCK_USAGE = { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 };

export function startMockModel(port) {
  let calls = 0;
  let delayMs = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const send = (code, obj) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    if (url.pathname === "/__stats") return send(200, { calls });
    if (url.pathname === "/__reset") { calls = 0; delayMs = 0; return send(200, { ok: true }); }
    if (url.pathname === "/__delay") { delayMs = Number(url.searchParams.get("ms")) || 0; return send(200, { delayMs }); }
    if (url.pathname.endsWith("/models")) return send(200, { object: "list", data: [{ id: "gpt-5-mini", object: "model" }] });
    if (!url.pathname.endsWith("/chat/completions")) return send(404, { error: { message: "not found" } });
    let raw = "";
    for await (const chunk of req) raw += chunk;
    calls++;
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    let model = "gpt-5-mini";
    try { model = JSON.parse(raw).model || model; } catch {}
    send(200, {
      id: `chatcmpl-test-${calls}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: `Test answer ${calls}.` } }],
      usage: MOCK_USAGE,
    });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({
    server,
    url: `http://127.0.0.1:${port}`,
    stats: () => ({ calls }),
    close: () => new Promise((r) => server.close(r)),
  })));
}
