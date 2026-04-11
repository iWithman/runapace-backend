import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { forbidden, json, notFound, errorJson } from "../../../../src/middleware/http";
import { getUserRole } from "../../../../src/services/authzService";
import { lookupEventById } from "../../../../shared/src/services/eventLookup";
import { rsvpPK, rsvpSK, checkinPK, checkinSK } from "../../../../shared/src/db/keys";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";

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

    const role = await getUserRole(clubId, authed.userId);
    if (role === "none") return forbidden("Members only", event);

    const item = await lookupEventById(clubId, eventId);
    if (!item) return notFound("Event not found", event);

    const [rsvpRes, checkinRes] = await Promise.all([
      ddb.send(
        new GetCommand({
          TableName: process.env.EVENT_RSVPS_TABLE!,
          Key: { PK: rsvpPK(eventId), SK: rsvpSK(authed.userId) },
          ConsistentRead: true
        })
      ),
      ddb.send(
        new GetCommand({
          TableName: process.env.EVENT_CHECKINS_TABLE!,
          Key: { PK: checkinPK(eventId), SK: checkinSK(authed.userId) },
          ConsistentRead: true
        })
      )
    ]);

    const rsvpedByMe = !!rsvpRes.Item;
    const checkedInByMe = !!checkinRes.Item;

    return json(
      200,
      {
        ...item,
        rsvpedByMe,
        checkedInByMe
      },
      event
    );
  } catch (err) {
    console.error("getEvent error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to get event", event);
  }
};
