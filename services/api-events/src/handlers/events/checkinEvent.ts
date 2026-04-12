import { PutCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
// import { ddb } from "../../../../shared/src/db/dynamo";
// import { requireAuth } from "../../../../src/middleware/requireAuth";
// import { forbidden, json, errorJson } from "../../../../src/middleware/http";
// import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
// import { getUserRole } from "../../../../src/services/authzService";
// import { lookupEventById } from "../../../../shared/src/services/eventLookup";
// import { checkinGsiPK, checkinGsiSK, checkinPK, checkinSK } from "../../../../shared/src/db/keys";
// import { verifyCheckinToken } from "../../../../src/lib/checkinToken";
// import { nowISO } from "../../../../src/utils/now";
// import { haversineMeters } from "../../../../src/utils/distance";
// import { bumpClubDaily, touchClubUserActivity } from "../../../../api-support/src/services/clubAnalyticsService";

import { ddb } from "@runapace/shared/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { forbidden, json, errorJson } from "@runapace/shared/middleware/http";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { getUserRole } from "@runapace/shared/services/authzService";
import { lookupEventById } from "@runapace/shared/services/eventLookup";
import { checkinGsiPK, checkinGsiSK, checkinPK, checkinSK } from "@runapace/shared/db/keys";
import { verifyCheckinToken } from "@runapace/shared/lib/checkinToken";
import { nowISO } from "@runapace/shared/utils/now";
import { haversineMeters } from "@runapace/shared/utils/distance";
import { bumpClubDaily, touchClubUserActivity } from "@runapace/shared/services/clubAnalyticsService";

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

    const clubId = event.pathParameters?.clubId as string;
    const eventId = event.pathParameters?.eventId as string;
    if (!clubId || !eventId) {
      return errorJson(400, "BAD_REQUEST", "Missing clubId/eventId", event);
    }

    const role = await getUserRole(clubId, authed.userId);
    if (role === "none") return forbidden("Members only", event);

    const existing = await lookupEventById(clubId, eventId);
    if (!existing) return errorJson(404, "NOT_FOUND", "Event not found", event);
    if ((existing as any).status === "canceled") return forbidden("Event canceled", event);

    let body: any = {};
    try {
      body = parseBody(event);
    } catch {
      return errorJson(400, "BAD_REQUEST", "Invalid JSON body", event);
    }

    const token = String(body.token ?? "");
    if (!token) return errorJson(400, "BAD_REQUEST", "Missing token", event);

    const secret = process.env.CHECKIN_TOKEN_SECRET || "";
    if (!secret) return errorJson(500, "CONFIG_ERROR", "Missing CHECKIN_TOKEN_SECRET", event);

    const payload = verifyCheckinToken(token, secret);
    if (!payload) return forbidden("Invalid token", event);

    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.exp <= nowSec) return forbidden("Token expired", event);

    if (payload.clubId !== clubId || payload.eventId !== eventId) {
      return forbidden("Token does not match event", event);
    }

    const lat = typeof body.lat === "number" ? body.lat : null;
    const lng = typeof body.lng === "number" ? body.lng : null;

    const eventLat = typeof (existing as any).lat === "number" ? (existing as any).lat : null;
    const eventLng = typeof (existing as any).lng === "number" ? (existing as any).lng : null;
    const radiusM =
      typeof (existing as any).checkinRadiusM === "number" ? (existing as any).checkinRadiusM : 150;

    let distanceM: number | null = null;

    if (eventLat != null && eventLng != null && lat != null && lng != null) {
      distanceM = Math.round(haversineMeters({ lat: eventLat, lng: eventLng }, { lat, lng }));
      if (distanceM > radiusM) {
        return errorJson(403, "TOO_FAR", `Too far from event (${distanceM}m > ${radiusM}m)`, event);
      }
    }

    const checkedInAt = nowISO();
    const method = String(
      body.method ?? (lat != null && lng != null ? "gps" : "token"),
    );

   // after you load `existing` event (you already do)
// ... inside handler after checkedInAt/method are computed, and you have `existing`

const ev: any = existing;

// your event uses `startAt` in RSVP handler, so use that
const startAt = ev.startAt ?? ev.startsAt ?? null;
const title = ev.title ?? ev.name ?? null;

const locationLabel =
  typeof ev.location === "string"
    ? ev.location
    : ev.location?.placeName || ev.location?.address1 || ev.location?.name || null;

// if your events store a club image key somewhere else, adjust this
const clubImageKey = ev.clubImageKey ?? null;
const clubImageUrl = ev.clubImageUrl ?? null;

const checkinItem = {
  PK: checkinPK(eventId),
  SK: checkinSK(authed.userId),

  clubId,
  eventId,
  userId: authed.userId,

  // ✅ denormalized fields used by profile activity feed
  startAt,
  title,
  locationLabel,
  clubImageKey,
  clubImageUrl,

  checkedInAt,
  method,
  lat,
  lng,
  distanceM,

  // ✅ match your real key helpers
  GSI1PK: checkinGsiPK(authed.userId),
  GSI1SK: checkinGsiSK(checkedInAt, eventId)
};



    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: process.env.EVENT_CHECKINS_TABLE!,
                Item: checkinItem,
                ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
              }
            },
            {
              Update: {
                TableName: process.env.EVENTS_TABLE!,
                Key: { PK: existing.PK, SK: existing.SK },
                UpdateExpression:
                  "SET checkedInCount = if_not_exists(checkedInCount, :z) + :inc",
                ExpressionAttributeValues: {
                  ":z": 0,
                  ":inc": 1
                },
                ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
              }
            }
          ]
        })
      );

      try {
        await bumpClubDaily(clubId, checkedInAt, { eventCheckins: 1 });
      } catch (aerr) {
        console.error("checkin bumpClubDaily failed:", aerr);
      }

      try {
        await touchClubUserActivity(
          clubId,
          authed.userId,
          checkedInAt,
          "checkin"
        );
      } catch (aerr) {
        console.error("checkin touchClubUserActivity failed:", aerr);
      }

      return json(200, { ok: true, checkedInAt }, event);
    } catch (err: any) {
      if (err?.name === "TransactionCanceledException") {
        return json(200, { ok: true, alreadyCheckedIn: true }, event);
      }
      throw err;
    }
  } catch (err) {
    console.error("checkinEvent error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to check in", event);
  }
};
