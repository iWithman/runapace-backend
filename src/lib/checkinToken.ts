import crypto from "crypto";

function b64urlEncode(input: string) {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function b64urlDecode(input: string) {
  const pad = 4 - (input.length % 4 || 4);
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(pad);
  return Buffer.from(base64, "base64").toString("utf8");
}

export type CheckinTokenPayload = {
  clubId: string;
  eventId: string;
  exp: number; 
  nonce: string;
};

export function signCheckinToken(payload: CheckinTokenPayload, secret: string) {
  const json = JSON.stringify(payload);
  const data = b64urlEncode(json);
  const sig = crypto.createHmac("sha256", secret).update(data).digest("base64");
  const sigUrl = sig.replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `${data}.${sigUrl}`;
}

export function verifyCheckinToken(token: string, secret: string): CheckinTokenPayload | null {
  const [data, sig] = String(token || "").split(".");
  if (!data || !sig) return null;

  const expected = crypto.createHmac("sha256", secret).update(data).digest("base64");
  const expectedUrl = expected.replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");

  const a = Buffer.from(sig);
  const b = Buffer.from(expectedUrl);
  if (a.length !== b.length) return null;
  if (!crypto.timingSafeEqual(a, b)) return null;

  let payload: any = null;
  try {
    payload = JSON.parse(b64urlDecode(data));
  } catch {
    return null;
  }

  if (!payload?.clubId || !payload?.eventId || !payload?.exp) return null;
  return payload as CheckinTokenPayload;
}
