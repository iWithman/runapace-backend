import { QueryCommand, BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { forbidden, json, errorJson } from "@runapace/shared/middleware/http";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { eventPK, rsvpPK, rsvpSK } from "../../../../shared/src/db/keys";
import { decodeCursor, encodeCursor, parseLimit } from "@runapace/shared/lib/pagination";
import { getUserRole } from "@runapace/shared/services/authzService";
import { chunk } from "lodash";

async function batchGetAll(params: any) {
  const out: any[] = [];
  let request = params;

  for (let i = 0; i < 5; i++) {
    const res = await ddb.send(new BatchGetCommand(request));

    const tableName = Object.keys(request.RequestItems)[0];
    const got = (res.Responses?.[tableName] ?? []) as any[];
    out.push(...got);

    const unprocessed = res.UnprocessedKeys;
    const still = unprocessed && Object.keys(unprocessed).length ? unprocessed : null;
    if (!still) break;

    request = { RequestItems: still };
  }

  return out;
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event?.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const role = await getUserRole(clubId, authed.userId);
    if (role === "none") return forbidden("Members only", event);

    const limit = parseLimit(event?.queryStringParameters?.limit, 20, 50);
    const cursor = decodeCursor(event?.queryStringParameters?.cursor);

    const q = await ddb.send(
      new QueryCommand({
        TableName: process.env.EVENTS_TABLE!,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: { ":pk": eventPK(clubId) },
        Limit: limit,
        ExclusiveStartKey: cursor,
        ScanIndexForward: true
      })
    );

    const rawEvents = (q.Items ?? []) as any[];

    const events = rawEvents.filter((e) => String(e?.status ?? "active") !== "canceled");

    const eventIds = events.map((e) => e.eventId).filter(Boolean);

    const rsvpedSet = new Set<string>();

    for (const group of chunk(eventIds, 100)) {
      const tableName = process.env.EVENT_RSVPS_TABLE!;
      const keys = group.map((eventId) => ({
        PK: rsvpPK(eventId),
        SK: rsvpSK(authed.userId)
      }));

      const rsvps = await batchGetAll({
        RequestItems: {
          [tableName]: {
            Keys: keys,
            ConsistentRead: true
          }
        }
      });

      for (const r of rsvps) {
        const eid = r.eventId || String(r.PK ?? "").replace("EVENT#", "");
        if (eid) rsvpedSet.add(eid);
      }
    }

    const items = events.map((e) => ({
      eventId: e.eventId,
      clubId: e.clubId,
      title: e.title,
      description: e.description ?? null,
      startAt: e.startAt ?? null,
      endAt: e.endAt ?? null,
      timezone: e.timezone ?? null,
      location: e.location ?? null,
      status: e.status ?? "active",
      rsvpCount: e.rsvpCount ?? 0,
      rsvpedByMe: rsvpedSet.has(e.eventId),
      checkedInCount: e.checkedInCount ?? 0,
      checkinRadiusM: e.checkinRadiusM ?? 150,
      lat: e.lat ?? null,
      lng: e.lng ?? null,
      createdAt: e.createdAt ?? null,
      updatedAt: e.updatedAt ?? null
    })).filter(e => e.status !== "canceled")

    return json(
      200,
      {
        items,
        nextCursor: encodeCursor(q.LastEvaluatedKey)
      },
      event
    );
  } catch (err) {
    console.error("listEvents error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to list events", event);
  }
};
