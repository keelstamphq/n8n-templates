// One fresh environment per test group: n8n + model mock + SMTP sink, all on 127.0.0.1.
import { readFileSync } from "node:fs";
import { startMockModel } from "./mock-model.mjs";
import { startSmtpSink } from "./smtp-sink.mjs";
import { startN8n, WEBHOOK_KEY } from "./n8n.mjs";

export async function freshEnvironment({ bin, ports, logFile }) {
  const model = await startMockModel(ports.model);
  const smtp = await startSmtpSink(ports.smtp);
  const n8n = await startN8n({ bin, port: ports.n8n, brokerPort: ports.broker, logFile });
  await n8n.setup();
  const creds = {
    webhook: await n8n.credential("Stop test webhook key", "httpHeaderAuth", { name: "X-Api-Key", value: WEBHOOK_KEY }),
    modelHeader: await n8n.credential("Stop test model key", "httpHeaderAuth", { name: "Authorization", value: "Bearer test-not-a-real-key" }),
    openai: await n8n.credential("Stop test model", "openAiApi", { apiKey: "test-not-a-real-key", url: `${model.url}/v1` }),
    smtp: await n8n.credential("Stop test SMTP", "smtp", { user: "", password: "", host: "127.0.0.1", port: ports.smtp, secure: false, disableStartTls: true }),
    n8nApi: await n8n.credential("Stop test n8n API", "n8nApi", { apiKey: n8n.apiKey, baseUrl: `${n8n.base}/api/v1` }),
  };
  return {
    model, smtp, n8n, creds,
    async close() {
      await n8n.stop().catch(() => {});
      await model.close().catch(() => {});
      await smtp.close().catch(() => {});
    },
  };
}

export const loadWorkflow = (path) => JSON.parse(readFileSync(path, "utf8"));
