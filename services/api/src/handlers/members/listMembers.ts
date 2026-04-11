import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { decodeCursor, encodeCursor } from "../../../../src/utils/cursor";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { errorJson, json } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { userPK } from "../../../../shared/src/db/keys";
import { signPublicMediaUrl } from "../../../../src/services/publicMediaService";

const lower = (s?: string | null) => (s || "").trim().toLowerCase();

const bibNorm = (s?: string | null) => (s || "").replace(/[^\d]/g, "").trim();
const bibPad6 = (digits: string) => digits.padStart(6, "0");

const chunk = <T,>(arr: T[], size: number) => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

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
    ExpressionAttributeValues = { ":pk": "MEMBERS", ":sk": `BIB#${bib}` };
  } else if (cityLower) {
    IndexName = "GSI3";
    KeyConditionExpression = "GSI3PK = :pk AND begins_with(GSI3SK, :sk)";
    ExpressionAttributeValues = {
      ":pk": `MEMBERS#CITY#${cityLower}`,
      ":sk": `NAME#${query || ""}`
    };
  } else {
    IndexName = "GSI2";
    KeyConditionExpression = "GSI2PK = :pk AND begins_with(GSI2SK, :sk)";
    ExpressionAttributeValues = { ":pk": "MEMBERS", ":sk": `NAME#${query}` };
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

  const hits = (res.Items || []) as any[];

  const userIds = Array.from(
    new Set(
      hits
        .map((u) => u.userId ?? String(u.PK || "").replace(/^USER#/, ""))
        .filter(Boolean)
        .map((x) => String(x))
    )
  );

  const usersById: Record<string, any> = {};

  for (const batch of chunk(userIds, 100)) {
    const keys = batch.map((id) => ({ PK: userPK(id) }));

    const batchRes = await ddb.send(
      new BatchGetCommand({
        RequestItems: {
          [process.env.USERS_TABLE!]: {
            Keys: keys,
            ConsistentRead: true
          }
        }
      })
    );

    const users = (batchRes.Responses?.[process.env.USERS_TABLE!] || []) as any[];
    for (const u of users) {
      const id = u.userId ?? String(u.PK || "").replace(/^USER#/, "");
      usersById[String(id)] = u;
    }
  }

  const items = (
    await Promise.all(
      userIds.map(async (id) => {
        const u = usersById[id];
        if (!u) return null;

        if ((u.deleteStatus ?? null) === "pending_delete") return null;
        if ((u.status ?? "active") !== "active") return null;

        const visibility = u.profileVisibility ?? "public";
        if (visibility === "private") return null;

        const avatarKey = u.avatarKey ?? null;

        return {
          userId: id,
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