import { badRequest, errorJson, json } from "@runapace/shared/middleware/http";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireClubMember } from "@runapace/shared/middleware/requireClubMember";
import { unreadChatCountForClub } from "@runapace/shared/services/notificationService";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event?.pathParameters?.clubId;
    if (!clubId) return badRequest("clubId is required", event);

    const memberCheck = await requireClubMember(clubId, authed.userId, event);
    if ((memberCheck as any)?.statusCode) return memberCheck;

    const count = await unreadChatCountForClub(authed.userId, clubId);
    return json(200, { ok: true, count }, event);
  } catch (err: any) {
    return errorJson(
      500,
      "INTERNAL_SERVER_ERROR",
      err?.message || "Failed to get unread chat count",
      event
    );
  }
};