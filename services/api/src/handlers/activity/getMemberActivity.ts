import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { errorJson, json } from "@runapace/shared/middleware/http";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";

function nowIso() {
  return new Date().toISOString();
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const userId = event.pathParameters?.userId;
    if (!userId) {
      return errorJson(400, "BAD_REQUEST", "Missing userId", event);
    }

    const isoNow = nowIso();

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
        .map((c: any) => ({
          eventId: String(c.eventId),
          clubId: String(c.clubId),
          title: c.title ?? null,
          startsAt: c.startAt ?? null,
          locationLabel: c.locationLabel ?? null,
          clubImageKey: c.clubImageKey ?? null,
          clubImageUrl: c.clubImageUrl ?? null,
          attended: true,
          checkedInAt: c.checkedInAt ?? null
        }))
        .filter(Boolean);

    return json(200, {
      nextRun: null,
      pastRuns
    }, event);
  } catch (err) {
    console.error("getMemberActivity error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to fetch activity", event);
  }
};
