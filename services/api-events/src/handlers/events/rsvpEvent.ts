import { TransactWriteCommand, GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { forbidden, json, errorJson, notFound } from "@runapace/shared/middleware/http";
import {
  rsvpPK,
  rsvpSK,
  rsvpGsiPK,
  rsvpGsiSK,
  rsvpGsi2PK,
  rsvpGsi2SK,
  userPK,
  clubAnalyticsPK,
  clubAnalyticsSK
} from "../../../../shared/src/db/keys";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { getUserRole } from "@runapace/shared/services/authzService";
import { lookupEventById } from "../../../../shared/src/services/eventLookup";
import { nowISO } from "@runapace/shared/utils/now";
import { listClubAdminUserIds } from "@runapace/shared/services/listClubAdminUserIds";
import { buildNotification, fanoutNotifications } from "@runapace/shared/services/notificationService";
import { actorLabel } from "@runapace/shared/lib/actorLabel"; 

function dayFromIso(iso: string) {
  return String(iso).slice(0, 10); // "YYYY-MM-DD"
}

function isoToEpochSeconds(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(String(iso));
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 1000);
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

    const existing = await lookupEventById(clubId, eventId);
    if (!existing) return notFound("Event not found", event);

    const createdAt = nowISO();

    const ev: any = existing;

    const startAt = ev.startAt ?? null;
    const title = ev.title ?? ev.name ?? null;

    const locationLabel =
      typeof ev.location === "string"
        ? ev.location
        : ev.location?.placeName || ev.location?.address1 || ev.location?.name || null;

    // LONG-TERM: epoch + GSI2 for future/past queries
    const startsAtEpoch = isoToEpochSeconds(startAt);

    const rsvpItem: any = {
      PK: rsvpPK(eventId),
      SK: rsvpSK(authed.userId),
      clubId,
      eventId,
      userId: authed.userId,
      startAt,
      title,
      locationLabel,
      createdAt,
      GSI1PK: rsvpGsiPK(authed.userId),
      GSI1SK: rsvpGsiSK(startAt || "0000", eventId)
    };

    if (startsAtEpoch != null) {
      rsvpItem.startsAtEpoch = startsAtEpoch;
      rsvpItem.GSI2PK = rsvpGsi2PK(authed.userId);
      rsvpItem.GSI2SK = rsvpGsi2SK(startsAtEpoch, eventId);
    }

    try {
      await ddb.send(
        new TransactWriteCommand({
          ReturnCancellationReasons: true,
          TransactItems: [
            {
              Put: {
                TableName: process.env.EVENT_RSVPS_TABLE!,
                Item: rsvpItem,
                ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
              }
            },
            {
              Update: {
                TableName: process.env.EVENTS_TABLE!,
                Key: { PK: ev.PK, SK: ev.SK },
                UpdateExpression: "SET rsvpCount = if_not_exists(rsvpCount, :z) + :inc",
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
                Key: {
                  PK: clubAnalyticsPK(clubId),
                  SK: clubAnalyticsSK(dayFromIso(createdAt))
                },
                UpdateExpression:
                  "ADD eventRsvps :inc SET updatedAt = :now, clubId = :clubId, #day = :day",
                ExpressionAttributeNames: {
                  "#day": "day"
                },
                ExpressionAttributeValues: {
                  ":inc": 1,
                  ":now": createdAt,
                  ":clubId": clubId,
                  ":day": dayFromIso(createdAt)
                }
              }
            }
          ]
        })
      );
    } catch (err: any) {
      if (err?.name === "TransactionCanceledException") {
        return json(200, { rsvped: true, alreadyRsvped: true }, event);
      }
      throw err;
    }

    try {
      const adminIds = await listClubAdminUserIds(clubId);
      const recipients = Array.from(new Set(adminIds)).filter((id) => id !== authed.userId);

      const meRes = await ddb.send(
        new GetCommand({
          TableName: process.env.USERS_TABLE!,
          Key: { PK: userPK(authed.userId) },
          ConsistentRead: true
        })
      );

      const me = meRes.Item as any | undefined;

      const actor = {
        displayName: me?.displayName ?? null,
        email: authed.email ?? null
      };

      const label = actorLabel(actor);

      if (recipients.length) {
        const eventName = (existing as any).name || (existing as any).title || "an event";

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
  } catch (err) {
    console.error("rsvpEvent error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to RSVP", event);
  }
};
