import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { decodeCursor, encodeCursor } from "../../../../src/utils/cursor";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { errorJson, json } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { signPublicMediaUrl } from "../../../../src/services/publicMediaService";

const lower = (s?: string | null) => (s || "").trim().toLowerCase();
const bibNorm = (s?: string | null) => (s || "").replace(/[^\d]/g, "").trim();
const bibPad6 = (digits: string) => digits.padStart(6, "0");

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const bucket = process.env.UPLOAD_BUCKET;
  if (!bucket) {
    return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);
  }

  const qs = event.queryStringParameters || {};

  const query = lower(qs.query ?? qs.q);
  const cityLower = lower(qs.city);
  const bibRaw = bibNorm(qs.bib);

  const limit = Math.min(Number(qs.limit || 20), 50);
  const cursor = decodeCursor(qs.cursor);

  if (!query && !cityLower && !bibRaw) {
    return errorJson(400, "BAD_REQUEST", "Provide query, city, or bib", event);
  }

  let IndexName = "";
  let KeyConditionExpression = "";
  let ExpressionAttributeValues: Record<string, any> = {};

  if (bibRaw) {
    const bib = bibPad6(bibRaw);
    IndexName = "GSI4";
    KeyConditionExpression = "GSI4PK = :pk AND begins_with(GSI4SK, :sk)";
    ExpressionAttributeValues = { ":pk": "USERS", ":sk": `BIB#${bib}` };
  } else if (cityLower) {
    IndexName = "GSI3";
    KeyConditionExpression = "GSI3PK = :pk AND begins_with(GSI3SK, :sk)";
    ExpressionAttributeValues = {
      ":pk": `USERS#CITY#${cityLower}`,
      ":sk": `NAME#${query || ""}`
    };
  } else {
    IndexName = "GSI2";
    KeyConditionExpression = "GSI2PK = :pk AND begins_with(GSI2SK, :sk)";
    ExpressionAttributeValues = { ":pk": "USERS", ":sk": `NAME#${query}` };
  }

  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.USERS_TABLE!,
      IndexName,
      KeyConditionExpression,
      ExpressionAttributeValues,
      Limit: limit,
      ExclusiveStartKey: cursor
    })
  );

  const items = (
    await Promise.all(
      (res.Items || []).map(async (u: any) => {
        if ((u.status ?? "active") !== "active") return null;
        if ((u.deleteStatus ?? null) === "pending_delete") return null;

        const visibility = u.profileVisibility ?? "public";
        if (visibility === "private") return null;

        const avatarKey = u.avatarKey ?? null;

        return {
          userId: u.userId ?? String(u.PK || "").replace(/^USER#/, ""),
          displayName: u.displayName ?? null,
          avatarKey,
          avatarUrl: await signPublicMediaUrl(bucket, avatarKey),
          homeCity: u.homeCity ?? null,
          bibId: u.bibId ?? null,
          pace: u.showPace ? (u.pace ?? null) : null
        };
      })
    )
  ).filter(Boolean);

  return json(
    200,
    {
      items,
      nextCursor: encodeCursor(res.LastEvaluatedKey)
    },
    event
  );
};