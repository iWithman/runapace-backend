import { PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { getSubscriptionOrDefault } from "../../billing/subscriptionRepo";

import { nanoid } from "nanoid";
import { ddb } from "../../db/dynamo";
import { eventPK, eventSK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { forbidden, json, errorJson, planLimit } from "../../middleware/http";
import { validateBody } from "../../middleware/validate";
import { createEventSchema } from "../../schemas/event.schema";
import { requirePermission } from "../../services/authzService";
import { nowISO } from "../../utils/now";
import { listClubMemberUserIds } from "../../services/listClubMemberUserIds";
import { notifyClubMembers } from "../../services/notificationService";
import { actorLabel } from "../../lib/actorLabel";
import { requireActiveUser } from "../../middleware/requireActiveUser";

function eventGsi(clubId: string, eventId: string) {
  return {
    GSI1PK: `EVENT#${eventId}`,
    GSI1SK: `CLUB#${clubId}`
  };
}

async function countUpcomingActiveEvents(clubId: string, nowIso: string) {
  const pk = eventPK(clubId);
  const skMin = `EVENT#${nowIso}`;

  let count = 0;
  let lastKey: any = undefined;

  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.EVENTS_TABLE!,
        KeyConditionExpression: "PK = :pk AND SK >= :skMin",
        ExpressionAttributeValues: {
          ":pk": pk,
          ":skMin": skMin,
          ":active": "active",
          ":null": null
        },
        ExpressionAttributeNames: {
          "#status": "status",
          "#canceledAt": "canceledAt"
        },
        FilterExpression: "#status = :active AND (#canceledAt = :null OR attribute_not_exists(#canceledAt))",
        ExclusiveStartKey: lastKey,
        Select: "COUNT"
      })
    );

    count += res.Count ?? 0;
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);

  return count;
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const authz = await requirePermission(clubId, authed.userId, "edit");
    if (!authz.ok) return forbidden("Requires owner/admin/editor", event);

    const sub = await getSubscriptionOrDefault(clubId, club.ownerUserId);

    if (sub.plan === "free") {
      const now = nowISO();
      const activeUpcoming = await countUpcomingActiveEvents(clubId, now);

      if (activeUpcoming >= 1) {
        return planLimit(
          "Free plan allows 1 active upcoming event. Upgrade to Pro for unlimited events.",
          {
            feature: "events",
            limit: 1,
            used: activeUpcoming,
            period: "total",
            plan: "free"
          },
          event
        );
      }
    }

    const body = await validateBody(event, createEventSchema);
    if ((body as any).statusCode) return body;

    const lat = typeof body.lat === "number" ? body.lat : null;
    const lng = typeof body.lng === "number" ? body.lng : null;
    const checkinRadiusM = typeof body.checkinRadiusM === "number" ? body.checkinRadiusM : 150;


    const eventId = nanoid();
    const createdAt = nowISO();

    const item = {
      ...eventGsi(clubId, eventId),
      PK: eventPK(clubId),
      SK: eventSK(body.startAt, eventId),
      clubId,
      eventId,
      title: body.title,
      startAt: body.startAt,
      location: body.location,
      description: body.description ?? null,
      status: "active",
      canceledAt: null,
      createdByUserId: authed.userId,
      rsvpCount: 0,
      createdAt,
      updatedAt: createdAt,
      lat,
      lng,
      checkinRadiusM
    }



    await ddb.send(
      new PutCommand({
        TableName: process.env.EVENTS_TABLE!,
        Item: item,
        ConditionExpression:
          "attribute_not_exists(PK) AND attribute_not_exists(SK)"
      })
    );


    try {
      const memberIds = await listClubMemberUserIds(clubId);

      const actor = {
        displayName: null,
        email: (authed as any).email ?? null,
      };

      const label = actorLabel(actor);
      const eventName = body.title ?? "an event";

      await notifyClubMembers({
        clubId,
        recipients: memberIds,
        actorUserId: authed.userId,
        actor,
        type: "EVENT_CREATED", 
        title: "New event",
        message: `${label} created ${eventName}`,
        route: `/clubs/${clubId}/events/${eventId}`,
        entity: { kind: "event", id: eventId },
        metadata: { clubId, eventId, action: "created" }
      });

      console.log("EVENT_CREATED notifications sent to", memberIds.length);
    } catch (nerr) {
      console.error("EVENT_CREATED notifications failed:", nerr);
    }
    return json(201, { eventId }, event);
  } catch (err) {
    console.error("createEvent error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to create event", event);
  }
};
