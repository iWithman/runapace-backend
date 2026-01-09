import { json } from "../../middleware/http";
import { requireAuth } from "../../middleware/requireAuth";
import { unreadCount } from "../../services/notificationService";

export const handler = async (event: any) => {
  const auth = requireAuth(event);
  if ("statusCode" in auth) return auth;

  const count = await unreadCount(auth.userId);
  return json(200, { count }, event);
};
