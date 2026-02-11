import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { clubMembersPK, userPK } from "../../db/keys";
import { decodeCursor, encodeCursor } from "../../db/pagination";
import { requireAuth } from "../../middleware/requireAuth";
import { forbidden, json } from "../../middleware/http";
import { getUserRole } from "../../services/authzService";

const lower = (s?: string | null) => (s || "").trim().toLowerCase();
const chunk = <T,>(arr: T[], size: number) => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const clubId = event.pathParameters?.clubId as string;
  if (!clubId) return forbidden("Missing clubId", event);

  const requesterRole = await getUserRole(clubId, authed.userId);
  if (requesterRole === "none") return forbidden("Members only", event);

  const qs = event.queryStringParameters || {};
  const query = lower(qs.query);

  const limit = Math.min(Number(qs.limit || 50), 100);
  const cursor = decodeCursor(qs.cursor);

  const pk = clubMembersPK(clubId);

  const fetchLimit = Math.min(limit * 3, 250);

  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      KeyConditionExpression: "#pk = :pk",
      ExpressionAttributeNames: { "#pk": "PK" },
      ExpressionAttributeValues: { ":pk": pk },
      Limit: fetchLimit,
      ExclusiveStartKey: cursor
    })
  );

  const memberships = ((res.Items || []) as any[]).filter(
    (m) => (m.status ?? "active") === "active" && !!m.userId
  );

  const userIds = Array.from(new Set(memberships.map((m) => String(m.userId))));
  const keys = userIds.map((uid) => ({ PK: userPK(uid) }));

  const usersById: Record<string, any> = {};

  for (const batch of chunk(keys, 100)) {
    const batchRes = await ddb.send(
      new BatchGetCommand({
        RequestItems: {
          [process.env.USERS_TABLE!]: {
            Keys: batch,
            ProjectionExpression:
              "userId, bibId, displayName, avatarKey, homeCity, pace, #status",
            ExpressionAttributeNames: {
              "#status": "status"
            }
          }
        }
      })
    );

    const users = (batchRes.Responses?.[process.env.USERS_TABLE!] || []) as any[];
    for (const u of users) usersById[u.userId] = u;
  }

  const items = memberships
    .map((m) => {
      const u = usersById[m.userId];
      if (!u) return null;

      if ((u.status ?? "active") !== "active") return null;

      return {
        clubId,
        userId: m.userId,
        role: m.role,
        status: m.status ?? "active",
        joinedAt: m.joinedAt ?? null,
        bibId: m.bibId ?? u.bibId ?? null,
        displayName: m.displayName ?? u.displayName ?? null,
        avatarKey: m.avatarKey ?? u.avatarKey ?? null,
        homeCity: m.homeCity ?? u.homeCity ?? null,
        pace: m.pace ?? u.pace ?? null,
        showPace: m.showPace ?? false
      };
    })
    .filter(Boolean) as any[];

  const filtered =
    query && query.length
      ? items.filter((it: any) => String(it.displayName ?? "").toLowerCase().includes(query))
      : items;

  return json(
    200,
    {
      items: filtered.slice(0, limit),
      nextCursor: encodeCursor(res.LastEvaluatedKey),
    },
    event
  );
};
