import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { errorJson, forbidden, json, notFound } from "../../../../src/middleware/http";
import { getUserRole } from "../../../../src/services/authzService";
import { lookupEventById } from "../../../../shared/src/services/eventLookup";
import { attendancePK, attendanceSK } from "../../../../shared/src/db/keys";
import { nowISO } from "../../../../src/utils/now";
import { verifyCheckinToken } from "../../../../src/services/checkinToken";
import { clubAnalyticsPK, clubAnalyticsSK } from "../../../../shared/src/db/keys";

function parseBody(event: any) {
  if (!event?.body) return {};
  if (typeof event.body === "object") return event.body;
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, "base64").toString("utf8")
    : event.body;
  return JSON.parse(raw);
}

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

    const role = await getUserRole(clubId, authed.userId);
    if (role === "none") return forbidden("Members only", event);

    const ev = await lookupEventById(clubId, eventId);
    if (!ev) return notFound("Event not found", event);

    let body: any = {};
    try {
      body = parseBody(event);
    } catch {
      return errorJson(400, "BAD_REQUEST", "Invalid JSON body", event);
    }

    const token = String(body.token ?? "");
    const verified = verifyCheckinToken(token);
    if (!verified || verified.clubId !== clubId || verified.eventId !== eventId) {
      return errorJson(401, "UNAUTHORIZED", "Invalid or expired token", event);
    }

    const checkedInAt = nowISO();
    const lat = typeof body.lat === "number" ? body.lat : null;
    const lng = typeof body.lng === "number" ? body.lng : null;
    const distanceM = typeof body.distanceM === "number" ? body.distanceM : null;

    const attItem = {
      PK: attendancePK(eventId),
      SK: attendanceSK(authed.userId),
      clubId,
      eventId,
      userId: authed.userId,
      checkedInAt,
      method: "qr",
      lat,
      lng,
      distanceM,
      createdAt: checkedInAt
    };

    await ddb.send(
      new TransactWriteCommand({
        ReturnCancellationReasons: true,
        TransactItems: [
          {
            Put: {
              TableName: process.env.EVENT_ATTENDANCE_TABLE!,
              Item: attItem,
              ConditionExpression:
                "attribute_not_exists(PK) AND attribute_not_exists(SK)",
            },
          },
          {
            Update: {
              TableName: process.env.EVENTS_TABLE!,
              Key: { PK: (ev as any).PK, SK: (ev as any).SK },
              UpdateExpression:
                "SET checkinCount = if_not_exists(checkinCount, :z) + :inc",
              ExpressionAttributeValues: {
                ":z": 0,
                ":inc": 1
              },
              ConditionExpression: "attribute_exists(PK)"
            }
          },
          {
            Update: {
              TableName: process.env.CLUB_ANALYTICS_DAILY_TABLE!,
              Key: { PK: clubAnalyticsPK(clubId), SK: clubAnalyticsSK(day) },
              UpdateExpression: "ADD eventCheckins :inc SET updatedAt = :now",
              ExpressionAttributeValues: {
                ":inc": 1,
                ":now": checkedInAt
              }
            }
          }
        ]
      })
    );

    const day = checkedInAt.slice(0, 10);



    return json(200, { checkedIn: true }, event);
  } catch (err: any) {
   if (err?.name === "TransactionCanceledException") {
     const reasons =
       err?.CancellationReasons ?? err?.$response?.CancellationReasons;
     const first = Array.isArray(reasons) ? reasons[0] : null;
     if (first?.Code === "ConditionalCheckFailed") {
       return json(200, { checkedIn: true, alreadyCheckedIn: true }, event);
     }
   }

    console.error("checkinEvent error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to check in", event);
  }
};
