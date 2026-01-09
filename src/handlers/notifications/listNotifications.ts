import { json } from "../../middleware/http";
import { requireAuth } from "../../middleware/requireAuth";
import { listMyNotifications } from "../../services/notificationService";

export const handler = async (event: any) => {
  const auth = requireAuth(event);
  if ("statusCode" in auth) return auth;

  const { limit, cursor } = event.queryStringParameters || {};
  const data = await listMyNotifications({
    userId: auth.userId,
    limitRaw: limit,
    cursor: cursor ?? null,
  });

  return json(200, data, event);
};
