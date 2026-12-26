// Minimal SMTP sink on 127.0.0.1: accepts every message and keeps it in memory.
// Nothing is delivered anywhere. No STARTTLS and no AUTH are offered.
import { createServer } from "node:net";
import { header, mailText } from "./util.mjs";

export function startSmtpSink(port) {
  const mails = [];
  const server = createServer((sock) => {
    let buf = "";
    let inData = false;
    let env = { from: "", to: [] };
    const reply = (s) => sock.write(s + "\r\n");
    reply("220 stop-test smtp sink");
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      for (;;) {
        if (inData) {
          const end = buf.indexOf("\r\n.\r\n");
          if (end < 0) return;
          const raw = buf.slice(0, end).replace(/\r\n\.\./g, "\r\n.");
          buf = buf.slice(end + 5);
          inData = false;
          mails.push({
            at: new Date().toISOString(),
            from: env.from,
            to: env.to,
            subject: header(raw, "Subject"),
            raw,
            text: mailText(raw),
          });
          env = { from: "", to: [] };
          reply("250 queued");
          continue;
        }
        const nl = buf.indexOf("\r\n");
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === "EHLO") { reply("250-stop-test"); reply("250-8BITMIME"); reply("250 SMTPUTF8"); }
        else if (cmd === "HELO") reply("250 stop-test");
        else if (cmd === "MAIL") { env.from = line.replace(/^MAIL FROM:\s*/i, ""); reply("250 ok"); }
        else if (cmd === "RCPT") { env.to.push(line.replace(/^RCPT TO:\s*/i, "")); reply("250 ok"); }
        else if (cmd === "DATA") { inData = true; reply("354 end with <CRLF>.<CRLF>"); }
        else if (cmd === "QUIT") { reply("221 bye"); sock.end(); return; }
        else reply("250 ok");
      }
    });
    sock.on("error", () => {});
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({
    mails,
    to: (addr) => mails.filter((m) => m.to.some((t) => t.toLowerCase().includes(addr.toLowerCase()))),
    close: () => new Promise((r) => server.close(r)),
  })));
}
