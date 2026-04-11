import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { errorJson, json } from "../../../../src/middleware/http";

const PAD_WIDTH = 11;
const padEpoch = (epochSeconds: number) =>
  String(epochSeconds).padStart(PAD_WIDTH, "0");

function nowIso() {
  return new Date().toISOString();
}

function nowEpochSec() {
  return Math.floor(Date.now() / 1000);
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const userId = authed.userId;

    const isoNow = nowIso();
    const epochNow = nowEpochSec();

    // ------------------------------------------------
    // 1️⃣ NEXT RUN (from RSVP GSI2)
    // ------------------------------------------------
    let nextRun: any = null;

    try {
      const fromSk = `TS#${padEpoch(epochNow)}#`;

      const nextQ = await ddb.send(
        new QueryCommand({
          TableName: process.env.EVENT_RSVPS_TABLE!,
          IndexName: "GSI2",
          KeyConditionExpression:
            "GSI2PK = :pk AND GSI2SK >= :from",
          ExpressionAttributeValues: {
            ":pk": `USER#${userId}`,
            ":from": fromSk
          },
          ScanIndexForward: true,
          Limit: 1
        })
      );

      const it = nextQ.Items?.[0] as any;

      if (it?.eventId && it?.clubId && it?.startAt) {
        nextRun = {
          eventId: String(it.eventId),
          clubId: String(it.clubId),
          title: it.title ?? null,
          startsAt: String(it.startAt),
          locationLabel: it.locationLabel ?? null,
          clubImageKey: it.clubImageKey ?? null,
          clubImageUrl: it.clubImageUrl ?? null,
          rsvpStatus: "going"
        };
      }
    } catch (err) {
      console.error("nextRun query failed:", err);
    }

    // ------------------------------------------------
    // 2️⃣ PAST RUNS (from CHECKINS GSI1)
    // ------------------------------------------------
    const pastQ = await ddb.send(
      new QueryCommand({
        TableName: process.env.EVENT_CHECKINS_TABLE!,
        IndexName: "GSI1",
        KeyConditionExpression:
          "GSI1PK = :pk AND GSI1SK < :to",
        ExpressionAttributeValues: {
          ":pk": `USER#${userId}`,
          ":to": `TS#${isoNow}#`
        },
        ScanIndexForward: false,
        Limit: 25
      })
    );

    const pastRuns =
      (pastQ.Items ?? [])
        .map((c: any) => {
          if (!c?.eventId || !c?.clubId) return null;

          return {
            eventId: String(c.eventId),
            clubId: String(c.clubId),
            title: c.title ?? null,
            startsAt: c.startAt ?? null,
            locationLabel: c.locationLabel ?? null,
            clubImageKey: c.clubImageKey ?? null,
            clubImageUrl: c.clubImageUrl ?? null,
            attended: true,
            checkedInAt: c.checkedInAt ?? null
          };
        })
        .filter(Boolean);

    return json(200, { nextRun, pastRuns }, event);
  } catch (err) {
    console.error("getMyActivity error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to fetch activity", event);
  }
};
