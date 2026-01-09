import { json } from "../../middleware/http";
import { requireAuth } from "../../middleware/requireAuth";
import { markAllRead } from "../../services/notificationService";

export const handler = async (event: any) => {
  const auth = requireAuth(event);
  if ("statusCode" in auth) return auth;

  const updated = await markAllRead(auth.userId, 200);
  return json(200, { ok: true, updated }, event);
};
