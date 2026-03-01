import crypto from "crypto";

function b64url(input: Buffer | string) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  return buf
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

export function signCheckinToken(params: {
  clubId: string;
  eventId: string;
  exp: number; // unix seconds
}) {
  const secret = process.env.CHECKIN_TOKEN_SECRET!;
  const payload = b64url(JSON.stringify(params));
  const sig = b64url(
    crypto.createHmac("sha256", secret).update(payload).digest()
  );
  return `${payload}.${sig}`;
}

export function verifyCheckinToken(token: string) {
  const secret = process.env.CHECKIN_TOKEN_SECRET!;
  const parts = String(token || "").split(".");
  if (parts.length !== 2) return null;

  const [payload, sig] = parts;
  const expected = b64url(
    crypto.createHmac("sha256", secret).update(payload).digest()
  );
  if (sig !== expected) return null;

  const raw = Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  const data = JSON.parse(raw);

  // basic validation
  if (!data?.clubId || !data?.eventId || !data?.exp) return null;

  const now = Math.floor(Date.now() / 1000);
  if (now > Number(data.exp)) return null;

  return data as { clubId: string; eventId: string; exp: number };
}
