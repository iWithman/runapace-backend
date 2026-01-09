import { badRequest, json, notFound } from "../../middleware/http";
import { requireAuth } from "../../middleware/requireAuth";
import { markNotificationRead } from "../../services/notificationService";

export const handler = async (event: any) => {
  const auth = requireAuth(event);
  if ("statusCode" in auth) return auth;

  const body = event.body ? JSON.parse(event.body) : null;
  const notificationId = body?.notificationId;
  const createdAt = body?.createdAt;

  if (!notificationId || !createdAt) {
    return badRequest("notificationId and createdAt are required", event);
  }

  try {
    await markNotificationRead({ userId: auth.userId, notificationId, createdAt });
    return json(200, { ok: true }, event);
  } catch (e: any) {
    // Dynamo conditional check failure => item not found
    if (e?.name === "ConditionalCheckFailedException") {
      return notFound("Notification not found", event);
    }
    throw e;
  }
};
