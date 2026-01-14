import { json } from "../../middleware/http";
import { requireActiveUser } from "../../middleware/requireActiveUser";
import { requireAuth } from "../../middleware/requireAuth";
import { unreadCount } from "../../services/notificationService";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;
  
    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

  const count = await unreadCount(authed.userId);
  return json(200, { count }, event);
};
