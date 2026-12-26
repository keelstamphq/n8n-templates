// Checks the test harness itself without n8n: model mock, SMTP sink, mail decoding and the report.
import { connect } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMockModel, MOCK_USAGE } from "./lib/mock-model.mjs";
import { startSmtpSink } from "./lib/smtp-sink.mjs";
import { http, mailText } from "./lib/util.mjs";
import { writeReport } from "./lib/report.mjs";

let fails = 0;
const ok = (cond, what) => { console.log(`${cond ? "OK  " : "FAIL"} ${what}`); if (!cond) fails++; };

const model = await startMockModel(15679);
await http(`${model.url}/__delay?ms=300`);
const t0 = Date.now();
const r = await http(`${model.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "x", messages: [] }) });
ok(r.status === 200 && r.json.usage.total_tokens === MOCK_USAGE.total_tokens, "mock answers with fixed usage");
ok(Date.now() - t0 >= 300, "mock delay works");
ok((await http(`${model.url}/__stats`)).json.calls === 1, "mock counts calls");
await model.close();

const smtp = await startSmtpSink(12525);
const html = 'Hello <a href=3D"http://127.0.0.1:5688/form-waiting/7?signature=3Dab&amp;x=3D1">Open the =\r\nreview form</a>';
await new Promise((resolve, reject) => {
  const s = connect(12525, "127.0.0.1");
  const steps = [
    "EHLO t", "MAIL FROM:<a@stop-test.local>", "RCPT TO:<approver@stop-test.local>", "DATA",
    `Subject: Please review\r\nContent-Type: text/html\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${html}\r\n.`, "QUIT",
  ];
  let i = 0;
  s.on("data", () => { if (i < steps.length) s.write(steps[i++] + "\r\n"); });
  s.on("end", resolve);
  s.on("error", reject);
});
const m = smtp.to("approver@stop-test.local")[0];
ok(!!m && m.subject === "Please review", "sink keeps the message and subject");
ok(m && /href="http:\/\/127\.0\.0\.1:5688\/form-waiting\/7\?signature=ab&amp;x=1"/.test(m.text) && m.text.includes("Open the review form"), "quoted-printable body decoded");
ok(mailText("A: b\r\n\r\nplain") === "plain", "plain body read");
await smtp.close();

const dir = mkdtempSync(join(tmpdir(), "stop-test-self-"));
writeReport({ out: dir, set: "v2", seconds: 1, results: [{ id: "G1a", title: "x", ok: true, pass: true, measured: "a|b" }, { id: "G2a", title: "y", ok: false, pass: false, measured: "z" }] });
const rep = readFileSync(join(dir, "report.md"), "utf8");
ok(rep.includes("## Not checked") && rep.includes("1 of 2 tests did not end as expected: G2a") && rep.includes("## Fix"), "report has the sections");
ok(!rep.toLowerCase().includes(["pene", "tration"].join("")), "report never uses the forbidden word");
rmSync(dir, { recursive: true, force: true });

console.log(fails ? `SELFTEST FAIL (${fails})` : "SELFTEST OK");
process.exit(fails ? 1 : 0);
