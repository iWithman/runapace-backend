import { TransactWriteCommand, GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { forbidden, json, notFound, errorJson } from "../../middleware/http";
import { rsvpPK, rsvpSK, userPK } from "../../db/keys";
import { nowISO } from "../../utils/now";
import { getUserRole } from "../../services/authzService";
import { lookupEventById } from "../../services/eventLookup";
import { listClubAdminUserIds } from "../../services/listClubAdminUserIds";
import { buildNotification, fanoutNotifications } from "../../services/notificationService";
import { actorLabel } from "../../lib/actorLabel";
import { requireActiveUser } from "../../middleware/requireActiveUser";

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
                ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)",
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

      try {
        const adminIds = await listClubAdminUserIds(clubId);

        const recipients = Array.from(new Set(adminIds)).filter(
          (id) => id !== authed.userId
        );

       const meRes = await ddb.send(
         new GetCommand({
           TableName: process.env.USERS_TABLE!,
           Key: { PK: userPK(authed.userId) },
         })
       );

       const me = meRes.Item as any | undefined;

       const actor = {
         displayName: me?.displayName ?? null,
         email: authed.email ?? null,
       };

        const label = actorLabel(actor);

        if (recipients.length) {
          const eventName =
            (existing as any).name || (existing as any).title || "an event";

          const items = recipients.map((userId) =>
            buildNotification({
              userId,
              actorUserId: authed.userId,
              actor, 
              type: "EVENT_RSVP",
              title: "New RSVP",
              message: `${label} RSVP’d to ${eventName}`, 
              clubId,
              entity: { kind: "event", id: eventId },
              route: `/clubs/${clubId}/events/${eventId}`,
              metadata: { clubId, eventId, action: "rsvp" }
            })
          );

          await fanoutNotifications(items);
        }
      } catch (nerr) {
        console.error("RSVP notifications failed:", nerr);
      }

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
