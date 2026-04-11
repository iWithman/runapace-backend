import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { clubMembersPK, userPK } from "../../../../shared/src/db/keys";
import { decodeCursor, encodeCursor } from "../../../../src/utils/cursor";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { forbidden, errorJson, json } from "../../../../src/middleware/http";
import { getUserRole } from "../../../../src/services/authzService";
import { signPublicMediaUrl } from "../../../../src/services/publicMediaService";

const lower = (s?: string | null) => (s || "").trim().toLowerCase();

const chunk = <T,>(arr: T[], size: number) => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const bucket = process.env.UPLOAD_BUCKET;
  if (!bucket) {
    return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);
  }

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
      ExpressionAttributeNames: {
        "#pk": "PK",
        "#status": "status"
      },
      ExpressionAttributeValues: {
        ":pk": pk,
        ":active": "active"
      },
      FilterExpression: "#status = :active",
      Limit: fetchLimit,
      ExclusiveStartKey: cursor
    })
  );

  const memberships = ((res.Items || []) as any[]).filter((m) => !!m.userId);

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
              "userId, bibId, displayName, avatarKey, homeCity, pace, showPace, #status, deleteStatus, profileVisibility",
            ExpressionAttributeNames: {
              "#status": "status"
            }
          }
        }
      })
    );

    const users = (batchRes.Responses?.[process.env.USERS_TABLE!] || []) as any[];
    for (const u of users) usersById[String(u.userId)] = u;
  }

  const items = (
    await Promise.all(
      memberships.map(async (m) => {
        const u = usersById[String(m.userId)];
        if (!u) return null;

        if ((u.status ?? "active") !== "active") return null;
        if ((u.deleteStatus ?? null) === "pending_delete") return null;

        const displayName = m.displayName ?? u.displayName ?? null;

        if (query && query.length) {
          const dn = String(displayName ?? "").toLowerCase();
          if (!dn.includes(query)) return null;
        }

        const showPace = m.showPace ?? u.showPace ?? false;
        const avatarKey = m.avatarKey ?? u.avatarKey ?? null;

        return {
          clubId,
          userId: m.userId,
          role: m.role,
          status: m.status ?? "active",
          joinedAt: m.joinedAt ?? null,
          bibId: m.bibId ?? u.bibId ?? null,
          displayName,
          avatarKey,
          avatarUrl: await signPublicMediaUrl(bucket, avatarKey),
          homeCity: m.homeCity ?? u.homeCity ?? null,
          pace: showPace ? (m.pace ?? u.pace ?? null) : null,
          showPace
        };
      })
    )
  ).filter(Boolean) as any[];

  return json(
    200,
    {
      items: items.slice(0, limit),
      nextCursor: encodeCursor(res.LastEvaluatedKey)
    },
    event
  );
};