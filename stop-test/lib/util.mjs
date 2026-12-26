// Small helpers shared by the stop test. No dependencies.
import { createHash } from "node:crypto";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sha256 = (s) => createHash("sha256").update(String(s), "utf8").digest("hex");

// Polls fn until it returns a truthy value or the time runs out.
export async function waitFor(fn, { timeoutMs = 30000, everyMs = 500, what = "condition" } = {}) {
  const until = Date.now() + timeoutMs;
  let last;
  while (Date.now() < until) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(everyMs);
  }
  throw new Error(`timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ""}`);
}

// fetch with a timeout; returns { status, headers, text, json }.
export async function http(url, { method = "GET", headers = {}, body, timeoutMs = 60000, redirect = "manual" } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method, headers, body, signal: ctl.signal, redirect });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, headers: res.headers, text, json };
  } finally {
    clearTimeout(t);
  }
}

// Decodes a quoted-printable body (enough for the emails n8n sends through nodemailer).
export function decodeQuotedPrintable(s) {
  const bytes = [];
  const src = s.replace(/=\r?\n/g, "");
  for (let i = 0; i < src.length; i++) {
    if (src[i] === "=" && /^[0-9A-F]{2}$/i.test(src.slice(i + 1, i + 3))) {
      bytes.push(parseInt(src.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(...Buffer.from(src[i], "utf8"));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

// Returns the readable text of a raw MIME message: every part, decoded, joined.
export function mailText(raw) {
  const out = [];
  const parts = raw.split(/\r?\n--[^\r\n]+\r?\n/);
  for (const p of parts) {
    const i = p.search(/\r?\n\r?\n/);
    if (i < 0) continue;
    const head = p.slice(0, i);
    let body = p.slice(i).trim();
    if (/content-transfer-encoding:\s*quoted-printable/i.test(head)) body = decodeQuotedPrintable(body);
    else if (/content-transfer-encoding:\s*base64/i.test(head)) {
      try { body = Buffer.from(body.replace(/\s+/g, ""), "base64").toString("utf8"); } catch {}
    }
    out.push(body);
  }
  return out.join("\n");
}

export function header(raw, name) {
  const m = raw.match(new RegExp(`^${name}:\\s*(.*(?:\\r?\\n[ \\t].*)*)`, "im"));
  return m ? m[1].replace(/\r?\n[ \t]+/g, " ").trim() : "";
}
