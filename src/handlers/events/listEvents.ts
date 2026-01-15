import { QueryCommand, BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { json, errorJson } from "../../middleware/http";
import { eventPK, rsvpPK, rsvpSK } from "../../db/keys";
import { decodeCursor, encodeCursor, parseLimit } from "../../utils/cursor";
import { chunk } from "../../utils/batch";
import { requireActiveUser } from "../../middleware/requireActiveUser";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event?.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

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

    const events = (q.Items ?? []) as any[];
    const eventIds = events.map((e) => e.eventId).filter(Boolean);

    const rsvpedSet = new Set<string>();

    for (const group of chunk(eventIds, 100)) {
      const res = await ddb.send(
        new BatchGetCommand({
          RequestItems: {
            [process.env.EVENT_RSVPS_TABLE!]: {
              Keys: group.map((eventId) => ({
                PK: rsvpPK(eventId),
                SK: rsvpSK(authed.userId)
              }))
            }
          }
        })
      );

      const rsvps = (res.Responses?.[process.env.EVENT_RSVPS_TABLE!] ?? []) as any[];
      for (const r of rsvps) {
        const eid = r.eventId || r.PK?.replace("EVENT#", "");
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
      location: e.location ?? e.location ?? null,
      rsvpCount: e.rsvpCount ?? 0,
      rsvpedByMe: rsvpedSet.has(e.eventId),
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
