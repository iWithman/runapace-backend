import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { errorJson, json } from "../../../../src/middleware/http";
import { signPublicMediaUrl } from "../../../../src/services/publicMediaService";

const safeStr = (v: any) => {
  const s = typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
  return s || null;
};

export const handler = async (event: any) => {
  try {
    const userId = String(event?.pathParameters?.userId ?? "").trim();
    if (!userId) return errorJson(400, "BAD_REQUEST", "Missing userId", event);

    const bucket = process.env.UPLOAD_BUCKET;
    if (!bucket) {
      return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);
    }

    const limitRaw = Number(event?.queryStringParameters?.limit ?? 20);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(50, limitRaw)) : 20;

    const checkinsRes = await ddb.send(
      new QueryCommand({
        TableName: process.env.EVENT_CHECKINS_TABLE!,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": `USER#${userId}` },
        ScanIndexForward: false,
        Limit: limit
      })
    );

    const checkins = (checkinsRes.Items ?? []) as any[];

    const pastRuns = await Promise.all(
      checkins.map(async (c) => {
        const clubImageKey = safeStr(c.clubImageKey);

        return {
          eventId: safeStr(c.eventId),
          clubId: safeStr(c.clubId),
          title: safeStr(c.title) ?? "Run",
          startsAt: safeStr(c.startsAt) ?? "",
          locationLabel: safeStr(c.locationLabel),
          clubImageKey,
          clubImageUrl: await signPublicMediaUrl(bucket, clubImageKey),
          attended: true,
          checkedInAt: safeStr(c.checkedInAt)
        };
      })
    );

    return json(200, { nextRun: null, pastRuns }, event);
  } catch (err) {
    console.error("getMemberPublicActivity error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to load member activity", event);
  }
};