import { QueryCommand, UpdateCommand, BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from '@runapace/shared/db/dynamo';
import { requireAuth } from '@runapace/shared/middleware/requireAuth';
import { requireActiveUser } from '@runapace/shared/middleware/requireActiveUser';
import { errorJson, forbidden, json } from '@runapace/shared/middleware/http';

// You can tighten this later (owner/admin checks, env flag, etc.)
function isAdminEmail(email?: string | null) {
  const e = String(email ?? "").toLowerCase();
  // TODO: replace with your real allow list
  return !!e && (e.endsWith("@iwiproductionz.com") || e.includes("withman"));
}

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

    if (!isAdminEmail((authed as any).email)) {
      return forbidden("Not allowed", event);
    }

    let body: any = {};
    try {
      body = parseBody(event);
    } catch {
      return errorJson(400, "BAD_REQUEST", "Invalid JSON body", event);
    }

    const targetUserId = String(body.userId ?? authed.userId);
    const limit = Math.max(1, Math.min(200, Number(body.limit ?? 100)));

    // 1) Query the most recent checkins for that user
    const q = await ddb.send(
      new QueryCommand({
        TableName: process.env.EVENT_CHECKINS_TABLE!,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: {
          ":pk": `USER#${targetUserId}`
        },
        ScanIndexForward: false,
        Limit: limit
      })
    );

    const items = (q.Items ?? []) as any[];

    // filter checkins missing fields
    const missing = items.filter((c) => !c?.startAt || !c?.title || !c?.locationLabel);

    if (missing.length === 0) {
      return json(200, { ok: true, updated: 0, scanned: items.length }, event);
    }

    // 2) BatchGet events for those checkins
    // Events table keys depend on your schema. Your lookupEventById does it,
    // but we’ll batch using the common pattern: PK=CLUB#... or EVENT#...
    //
    // If your Events table is keyed by (PK,SK) where PK is CLUB#${clubId} and SK is EVENT#${eventId}
    // you must adjust this mapping below.
    //
    // EASIEST: since you already have lookupEventById(clubId,eventId) in services,
    // I can rewrite this to call that. But you asked for full code: here is batch get version.

    // ⚠️ ADJUST THESE if your Events table key pattern differs:
    const eventKey = (clubId: string, eventId: string) => ({
      PK: `CLUB#${clubId}`,
      SK: `EVENT#${eventId}`
    });

    const uniqueEventKeys = new Map<string, any>();
    for (const c of missing) {
      const clubId = String(c.clubId ?? "");
      const eventId = String(c.eventId ?? "");
      if (!clubId || !eventId) continue;

      const k = `${clubId}::${eventId}`;
      if (!uniqueEventKeys.has(k)) uniqueEventKeys.set(k, eventKey(clubId, eventId));
    }

    const keys = Array.from(uniqueEventKeys.values());

    // BatchGet max 100 keys per request
    const chunks: any[][] = [];
    for (let i = 0; i < keys.length; i += 100) chunks.push(keys.slice(i, i + 100));

    const eventsByKey = new Map<string, any>();

    for (const chunk of chunks) {
      const bg = await ddb.send(
        new BatchGetCommand({
          RequestItems: {
            [process.env.EVENTS_TABLE!]: {
              Keys: chunk
            }
          }
        })
      );

      const got = (bg.Responses?.[process.env.EVENTS_TABLE!] ?? []) as any[];
      for (const ev of got) {
        const clubId = String(ev.clubId ?? "").trim();
        // derive eventId from SK if needed
        const eventId =
          String(ev.eventId ?? "").trim() ||
          String(ev.SK ?? "").replace(/^EVENT#/, "").trim();

        if (!clubId || !eventId) continue;
        eventsByKey.set(`${clubId}::${eventId}`, ev);
      }
    }

    // 3) Update checkins that we can enrich
    let updated = 0;

    for (const c of missing) {
      const clubId = String(c.clubId ?? "");
      const eventId = String(c.eventId ?? "");
      const ev = eventsByKey.get(`${clubId}::${eventId}`);
      if (!ev) continue;

      const startAt = ev.startAt ?? ev.startsAt ?? null;
      const title = ev.title ?? ev.name ?? null;

      const locationLabel =
        typeof ev.location === "string"
          ? ev.location
          : ev.location?.placeName || ev.location?.address1 || ev.location?.name || null;

      const clubImageKey = ev.clubImageKey ?? null;
      const clubImageUrl = ev.clubImageUrl ?? null;

      // Only update if we have something meaningful
      if (!startAt && !title && !locationLabel && !clubImageKey) continue;

      await ddb.send(
        new UpdateCommand({
          TableName: process.env.EVENT_CHECKINS_TABLE!,
          Key: { PK: c.PK, SK: c.SK },
          UpdateExpression:
            "SET #startAt = if_not_exists(#startAt, :startAt), #title = if_not_exists(#title, :title), #locationLabel = if_not_exists(#locationLabel, :locationLabel), #clubImageKey = if_not_exists(#clubImageKey, :clubImageKey)",
          ExpressionAttributeNames: {
            "#startAt": "startAt",
            "#title": "title",
            "#locationLabel": "locationLabel",
            "#clubImageKey": "clubImageKey"
          },
          ExpressionAttributeValues: {
            ":startAt": startAt,
            ":title": title,
            ":locationLabel": locationLabel,
            ":clubImageKey": clubImageKey
          }
        })
      );

      updated += 1;
    }

    return json(200, { ok: true, updated, scanned: items.length, missing: missing.length }, event);
  } catch (err) {
    console.error("backfillCheckins error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Backfill failed", event);
  }
};
