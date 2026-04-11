import { requireAuth } from "../../../../src/middleware/requireAuth";
import { forbidden, json, errorJson } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { requirePermission } from "../../../../src/services/authzService";
import { lookupEventById } from "../../../../shared/src/services/eventLookup";
import { signCheckinToken } from "../../../../src/lib/checkinToken";
import { nanoid } from "nanoid";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;
    const eventId = event.pathParameters?.eventId as string;
    if (!clubId || !eventId) {
      return errorJson(400, "BAD_REQUEST", "Missing clubId/eventId", event);
    }

    const authz = await requirePermission(clubId, authed.userId, "edit");
    if (!authz.ok) return forbidden("Requires owner/admin/editor", event);

    const existing = await lookupEventById(clubId, eventId);
    if (!existing) return errorJson(404, "NOT_FOUND", "Event not found", event);

    const secret = process.env.CHECKIN_TOKEN_SECRET || "";
    if (!secret) return errorJson(500, "CONFIG_ERROR", "Missing CHECKIN_TOKEN_SECRET", event);

    const nowSec = Math.floor(Date.now() / 1000);
    const exp = nowSec + 2 * 60 * 60;

    const token = signCheckinToken(
      {
        clubId,
        eventId,
        exp,
        nonce: nanoid()
      },
      secret
    );

    return json(200, { token, expiresAt: new Date(exp * 1000).toISOString() }, event);
  } catch (err) {
    console.error("getEventCheckinToken error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to create token", event);
  }
};
