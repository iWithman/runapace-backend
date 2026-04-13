import jwt from "jsonwebtoken";
import jwkToPem from "jwk-to-pem";

let cachedPems: Record<string, string> | null = null;

async function getPems(): Promise<Record<string, string>> {
  if (cachedPems) return cachedPems;

  const issuer = `https://cognito-idp.us-east-1.amazonaws.com/${process.env.COGNITO_USER_POOL_ID}`;
  const res = await fetch(`${issuer}/.well-known/jwks.json`);
  const data = await res.json();

  const pems: Record<string, string> = {};
  for (const key of data.keys || []) {
    pems[key.kid] = jwkToPem(key);
  }

  cachedPems = pems;
  return pems;
}

export async function verifyWsToken(token?: string) {
  if (!token) throw new Error("Missing token");

  const decoded: any = jwt.decode(token, { complete: true });
  if (!decoded?.header?.kid) throw new Error("Invalid token");

  const pems = await getPems();
  const pem = pems[decoded.header.kid];
  if (!pem) throw new Error("Unknown token kid");

  const issuer = `https://cognito-idp.us-east-1.amazonaws.com/${process.env.COGNITO_USER_POOL_ID}`;

  return jwt.verify(token, pem, { issuer }) as any;
}