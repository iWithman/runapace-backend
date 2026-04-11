import { requireAuth } from "../../../../src/middleware/requireAuth";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { errorJson, json } from "../../../../src/middleware/http";
import { requireClubAdminOrOwner } from "../../../../src/middleware/requireClubAdmin";
import { lookupEventById } from "../../../../shared/src/services/eventLookup";
import { signCheckinToken } from "../../../../src/services/checkinToken";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event?.pathParameters?.clubId as string;
    const eventId = event?.pathParameters?.eventId as string;
    if (!clubId || !eventId) {
      return errorJson(400, "BAD_REQUEST", "Missing clubId/eventId", event);
    }

    const guard = await requireClubAdminOrOwner(clubId, authed.userId, event);
    if (guard) return guard;

    const ev = await lookupEventById(clubId, eventId);
    if (!ev) return errorJson(404, "NOT_FOUND", "Event not found", event);

    const exp = Math.floor(Date.now() / 1000) + 120; // 2 minutes
    const token = signCheckinToken({ clubId, eventId, exp });

    return json(200, { token, expiresAt: exp }, event);
  } catch (err) {
    console.error("getCheckinToken error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to create token", event);
  }
};
