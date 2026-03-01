import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { decodeCursor, encodeCursor } from "../../db/pagination";
import { requireAuth } from "../../middleware/requireAuth";
import { errorJson, json } from "../../middleware/http";
import { requireActiveUser } from "../../middleware/requireActiveUser";

const lower = (s?: string | null) => (s || "").trim().toLowerCase();
const bibNorm = (s?: string | null) => (s || "").replace(/[^\d]/g, "").trim();

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const qs = event.queryStringParameters || {};

  const query = lower(qs.query);
  const cityLower = lower(qs.city);
  const bib = bibNorm(qs.bib);

  const limit = Math.min(Number(qs.limit || 20), 50);
  const cursor = decodeCursor(qs.cursor);

  if (!query && !cityLower && !bib) {
    return errorJson(400, "BAD_REQUEST", "Provide query, city, or bib", event);
  }

  let IndexName = "";
  let KeyConditionExpression = "";
  let ExpressionAttributeValues: Record<string, any> = {};

  // bib search
  if (bib) {
    IndexName = "GSI4";
    KeyConditionExpression = "GSI4PK = :pk AND begins_with(GSI4SK, :sk)";
    ExpressionAttributeValues = { ":pk": "USERS", ":sk": `BIB#${bib}` };
  }
  // city (+ optional name prefix)
  else if (cityLower) {
    IndexName = "GSI3";
    KeyConditionExpression = "GSI3PK = :pk AND begins_with(GSI3SK, :sk)";
    ExpressionAttributeValues = {
      ":pk": `USERS#CITY#${cityLower}`,
      ":sk": `NAME#${query || ""}`,
    };
  }
  // name prefix
  else {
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

  const items = (res.Items || []).map((u: any) => {
    // ✅ hide disabled users from global search
    if ((u.status ?? "active") !== "active") return null;

    const visibility = u.profileVisibility ?? "public";
    if (visibility === "private") return null;

    return {
      userId: u.userId ?? String(u.PK || "").replace(/^USER#/, ""),
      displayName: u.displayName ?? null,
      avatarKey: u.avatarKey ?? null,
      homeCity: u.homeCity ?? null,
      bibId: u.bibId ?? null,
      pace: u.showPace ? (u.pace ?? null) : null
    };
  }).filter(Boolean);


  return json(
    200,
    {
      items,
      nextCursor: encodeCursor(res.LastEvaluatedKey)
    },
    event
  );
};
