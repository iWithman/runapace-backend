import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { errorJson, json } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { requireClubAdminOrOwner } from "../../../../src/middleware/requireClubAdmin";
import { lookupEventById } from "../../../../shared/src/services/eventLookup";
import { attendancePK } from "../../../../shared/src/db/keys";

export const handler = async (event: any) => {
  try 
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

    const rsvpCount = Number((ev as any).rsvpCount ?? 0);
    const checkinCountFromEvent = (ev as any).checkinCount;
    const hasCheckinCount = typeof checkinCountFromEvent === "number";

    let checkedIn = 0;

    if (hasCheckinCount) {
      checkedIn = Number(checkinCountFromEvent ?? 0);
    } else {
      const res = await ddb.send(
        new QueryCommand({
          TableName: process.env.EVENT_ATTENDANCE_TABLE!,
          KeyConditionExpression: "PK = :pk",
          ExpressionAttributeValues: {
            ":pk": attendancePK(eventId)
          },
          Select: "COUNT"
        })
      );
      checkedIn = res.Count ?? 0;
    }

    const checkinRate =
      rsvpCount > 0 ? Math.round((checkedIn / rsvpCount) * 1000) / 1000 : 0;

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
    return errorJson(500, "INTERNAL_ERROR", "Failed to load event analytics", event);
  }
};
