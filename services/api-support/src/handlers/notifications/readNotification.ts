import { badRequest, json, notFound } from "@runapace/shared/middleware/http";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { markNotificationRead } from "@runapace/shared/services/notificationService";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;
  
    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

  const body = event.body ? JSON.parse(event.body) : null;
  const notificationId = body?.notificationId;
  const createdAt = body?.createdAt;

  if (!notificationId || !createdAt) {
    return badRequest("notificationId and createdAt are required", event);
  }

  try {
    await markNotificationRead({ userId: authed.userId, notificationId, createdAt });
    return json(200, { ok: true }, event);
  } catch (e: any) {
    // Dynamo conditional check failure => item not found
    if (e?.name === "ConditionalCheckFailedException") {
      return notFound("Notification not found", event);
    }
    throw e;
  }
};
