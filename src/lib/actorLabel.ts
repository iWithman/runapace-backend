export function actorLabel(actor?: { displayName?: string | null; email?: string | null }) {
  return actor?.displayName || actor?.email || "Someone";
}
