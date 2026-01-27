// src/handlers/members/listMembers.handler.ts
import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { decodeCursor, encodeCursor } from "../../db/pagination";
import { requireAuth } from "../../middleware/requireAuth";
import { errorJson, json } from "../../middleware/http";
import { requireActiveUser } from "../../middleware/requireActiveUser";
import { userPK } from "../../db/keys";

const lower = (s?: string | null) => (s || "").trim().toLowerCase();
const bibNorm = (s?: string | null) => (s || "").replace(/[^\d]/g, "").trim();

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

  const qs = event.queryStringParameters || {};

  const query = lower(qs.query ?? qs.q);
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

  if (bib) {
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

  // 1) Query the GSI (fast, but eventually consistent)
  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.USERS_TABLE!,
      IndexName,
      KeyConditionExpression,
      ExpressionAttributeValues,
      Limit: limit,
      ExclusiveStartKey: cursor,
    })
  );

  const hits = (res.Items || []) as any[];

  // 2) Extract userIds from the hits (don’t trust status/visibility here)
  const userIds = Array.from(
    new Set(
      hits
        .map((u) => u.userId ?? String(u.PK || "").replace(/^USER#/, ""))
        .filter(Boolean)
        .map((x) => String(x))
    )
  );

  // 3) Consistent read from base table to get the truth
  const usersById: Record<string, any> = {};

  for (const batch of chunk(userIds, 100)) {
    const keys = batch.map((id) => ({ PK: userPK(id) }));

    const batchRes = await ddb.send(
      new BatchGetCommand({
        RequestItems: {
          [process.env.USERS_TABLE!]: {
            Keys: keys,
            ConsistentRead: true
          },
        },
      })
    );

    const users = (batchRes.Responses?.[process.env.USERS_TABLE!] || []) as any[];
    for (const u of users) {
      const id = u.userId ?? String(u.PK || "").replace(/^USER#/, "");
      usersById[String(id)] = u;
    }
  }

  const items = userIds
    .map((id) => {
      const u = usersById[id];
      if (!u) return null;

      if ((u.status ?? "active") !== "active") return null;

      const visibility = u.profileVisibility ?? "public";
      if (visibility === "private") return null;

      return {
        userId: id,
        displayName: u.displayName ?? null,
        avatarKey: u.avatarKey ?? null,
        homeCity: u.homeCity ?? null,
        bibId: u.bibId ?? null,
        pace: u.showPace ? (u.pace ?? null) : null
      };
    })
    .filter(Boolean);

  return json(
    200,
    {
      items,
      nextCursor: encodeCursor(res.LastEvaluatedKey)
    },
    event
  );
};
