import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { forbidden, json, errorJson } from "@runapace/shared/middleware/http";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { requirePermission } from "@runapace/shared/services/authzService";
import { lookupEventById } from "../../../../shared/src/services/eventLookup";
import { checkinPK } from "../../../../shared/src/db/keys";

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

    const rsvpCount = Number((existing as any).rsvpCount ?? 0);

    let checkedIn = 0;
    let hasCheckinCount = false;

    if (typeof (existing as any).checkedInCount === "number") {
      checkedIn = Number((existing as any).checkedInCount);
      hasCheckinCount = true;
    } else {
      const countRes = await ddb.send(
        new QueryCommand({
          TableName: process.env.EVENT_CHECKINS_TABLE!,
          KeyConditionExpression: "PK = :pk",
          ExpressionAttributeValues: { ":pk": checkinPK(eventId) },
          Select: "COUNT"
        })
      );

      checkedIn = Number(countRes.Count ?? 0);
      hasCheckinCount = false;
    }

    const checkinRate = rsvpCount > 0 ? checkedIn / rsvpCount : 0;

    return json(
      200,
      {
        clubId,
        eventId,
        rsvpCount,
        checkedIn,
        checkinRate,
        hasCheckinCount
      },
      event
    );
  } catch (err) {
    console.error("getEventAnalytics error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to get event analytics", event);
  }
};
