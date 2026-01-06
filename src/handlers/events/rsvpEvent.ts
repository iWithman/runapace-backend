import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { forbidden, json, notFound, errorJson } from "../../middleware/http";
import { rsvpPK, rsvpSK } from "../../db/keys";
import { nowISO } from "../../utils/now";
import { getUserRole } from "../../services/authzService";
import { lookupEventById } from "../../services/eventLookup";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const clubId = event?.pathParameters?.clubId as string;
    const eventId = event?.pathParameters?.eventId as string;
    if (!clubId || !eventId) {
      return errorJson(400, "BAD_REQUEST", "Missing clubId/eventId", event);
    }

    const role = await getUserRole(clubId, authed.userId);
    if (role === "none") return forbidden("Members only", event);

    const existing = await lookupEventById(clubId, eventId);
    if (!existing) return notFound("Event not found", event);

    const createdAt = nowISO();

    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: process.env.EVENT_RSVPS_TABLE!,
                Item: {
                  PK: rsvpPK(eventId),
                  SK: rsvpSK(authed.userId),
                  eventId,
                  clubId,
                  userId: authed.userId,
                  createdAt
                },
                ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
              }
            },
            {
              Update: {
                TableName: process.env.EVENTS_TABLE!,
                Key: { PK: existing.PK, SK: existing.SK },
                UpdateExpression: "SET rsvpCount = if_not_exists(rsvpCount, :z) + :inc",
                ExpressionAttributeValues: {
                  ":z": 0,
                  ":inc": 1
                },
                ConditionExpression: "attribute_exists(PK)"
              }
            }
          ]
        })
      );

      return json(200, { rsvped: true }, event);
    } catch (err: any) {
      if (err?.name === "TransactionCanceledException") {
        return json(200, { rsvped: true, alreadyRsvped: true }, event);
      }
      throw err;
    }
  } catch (err) {
    console.error("rsvpEvent error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to RSVP", event);
  }
};
