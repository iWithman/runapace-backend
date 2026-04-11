export function decodeCursor(cursor?: string): any | undefined {
  if (!cursor) return undefined;
  try {
    const json = Buffer.from(cursor, "base64").toString("utf8");
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

export function encodeCursor(lastKey?: any): string | null {
  if (!lastKey) return null;
  return Buffer.from(JSON.stringify(lastKey), "utf8").toString("base64");
}

export function parseLimit(raw: any, def = 20, max = 50) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(Math.floor(n), max);
}
