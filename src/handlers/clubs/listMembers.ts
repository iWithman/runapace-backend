import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { clubMembersPK, userPK } from "../../db/keys";
import { decodeCursor, encodeCursor } from "../../db/pagination";
import { requireAuth } from "../../middleware/requireAuth";
import { forbidden, json } from "../../middleware/http";
import { getUserRole } from "../../services/authzService";

const chunk = <T,>(arr: T[], size: number) => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const clubId = event.pathParameters?.clubId as string;

  // Members-only endpoint
  const requesterRole = await getUserRole(clubId, authed.userId);
  if (requesterRole === "none") return forbidden("Members only", event);

  const canSeeContact = requesterRole === "owner" || requesterRole === "admin";

  const limit = Math.min(Number(event.queryStringParameters?.limit || 50), 100);
  const cursor = decodeCursor(event.queryStringParameters?.cursor);

  // 1) Membership rows
  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": clubMembersPK(clubId) },
      Limit: limit,
      ExclusiveStartKey: cursor,
    })
  );

  const memberships = (res.Items || []) as any[];

  // 2) BatchGet user profiles from UsersTable
  const userIds = memberships.map((m) => m.userId).filter(Boolean);
  const keys = userIds.map((uid) => ({ PK: userPK(uid) }));

  const usersById: Record<string, any> = {};

  for (const batch of chunk(keys, 100)) {
    const batchRes = await ddb.send(
      new BatchGetCommand({
        RequestItems: {
          [process.env.USERS_TABLE!]: {
            Keys: batch,
          },
        },
      })
    );

    const users = (batchRes.Responses?.[process.env.USERS_TABLE!] || []) as any[];
    for (const u of users) usersById[u.userId] = u;
  }

  const items = memberships.map((m) => {
    const u = usersById[m.userId] || null;

    return {
      clubId,
      userId: m.userId,
      role: m.role,
      status: m.status ?? "active",
      joinedAt: m.joinedAt ?? null,

      bibId: u?.bibId ?? null,
      displayName: u?.displayName ?? null,
      avatarKey: u?.avatarKey ?? null,

      email: canSeeContact ? (u?.email ?? null) : null,
      phoneNumber: canSeeContact ? (u?.phoneNumber ?? null) : null,
    };
  });

  return json(
    200,
    {
      items,
      nextCursor: encodeCursor(res.LastEvaluatedKey),
    },
    event
  );
};
