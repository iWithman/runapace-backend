export const encodeCursor = (lek: Record<string, any> | undefined) => {
  if (!lek) return null;
  return Buffer.from(JSON.stringify(lek)).toString("base64");
};

export const decodeCursor = (cursor?: string | null) => {
  if (!cursor) return undefined;
  return JSON.parse(Buffer.from(cursor, "base64").toString("utf8"));
};
