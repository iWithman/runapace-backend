import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { nanoid } from "nanoid";

import { ddb } from "@runapace/shared/db/dynamo";
import { clubPK, eventPK, eventSK, userPK } from "@runapace/shared/db/keys";

import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { forbidden, json, errorJson, planLimit } from "@runapace/shared/middleware/http";
import { validateBody } from "@runapace/shared/middleware/validate";
import { createEventSchema } from "@runapace/shared/schemas/event.schema";

import { requirePermission } from "@runapace/shared/services/authzService";
import { nowISO } from "@runapace/shared/utils/now";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";

import { listClubMemberUserIds } from "@runapace/shared/services/listClubMemberUserIds";
import { notifyClubMembers } from "@runapace/shared/services/notificationService";
import { actorLabel } from "@runapace/shared/lib/actorLabel";

import { getOwnerPlanForClub } from "@runapace/shared/middleware/ownerPlan";
import { putClubActivity } from "../../../../api-feed/src/services/clubFeedService";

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
        FilterExpression:
          "#status = :active AND (#canceledAt = :null OR attribute_not_exists(#canceledAt))",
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
  const clubId = event.pathParameters?.clubId as string;
  if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

  const CLUBS_TABLE = process.env.CLUBS_TABLE!;

  const clubRes = await ddb.send(
    new GetCommand({
      TableName: CLUBS_TABLE,
      Key: { PK: clubPK(clubId) }
    })
  );
  const club = clubRes.Item as any;

  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const authz = await requirePermission(clubId, authed.userId, "edit");
    if (!authz.ok) return forbidden("Requires owner/admin/editor", event);

    const { ownerPlan } = await getOwnerPlanForClub(clubId);

    if (ownerPlan === "free") {
      const now = nowISO();
      const used = await countUpcomingActiveEvents(clubId, now);

      const LIMIT = 1;
      if (used >= LIMIT) {
        return planLimit(
          "Free plan allows 1 active upcoming event. Upgrade to Pro for unlimited events.",
          {
            feature: "events",
            plan: "free",
            limit: LIMIT,
            used,
            period: "total"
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
    };

    await ddb.send(
      new PutCommand({
        TableName: process.env.EVENTS_TABLE!,
        Item: item,
        ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
      })
    );

    const userRes = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) }
      })
    );
    const user = userRes.Item as any | undefined;

    try {
      const locLabel =
        typeof body.location === "string"
          ? body.location
          : body.location?.placeName || body.location?.name || null;

      await putClubActivity({
        clubId,
        clubName: club?.name ?? null,
        clubImageKey: club?.imageKey ?? null,
        clubImageUrl: club?.imageUrl ?? null,
        type: "EVENT_CREATED",
        createdAtISO: createdAt,
        actorUserId: authed.userId,
        actorDisplayName: user?.displayName ?? "Runner",
        actorAvatarKey: user?.avatarKey ?? null,
        actorAvatarUrl: user?.avatarUrl ?? null,
        eventId,
        title: body.title ?? null,
        startsAtISO: body.startAt ?? null,
        locationLabel: locLabel,
        route: `/clubs/${clubId}/events/${eventId}`,
        metadata: { action: "event_created" }
      });

    } catch (e) {
      console.error("club feed write failed (event):", e);
    }

    try {
      const memberIds = await listClubMemberUserIds(clubId);

      const actor = {
        displayName: null,
        email: (authed as any).email ?? null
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
