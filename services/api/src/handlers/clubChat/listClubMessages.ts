import { QueryCommand, BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubChatPK, clubChatMessageSK, userPK } from "@runapace/shared/db/keys";
import { getMembershipJoinedAt } from "@runapace/shared/chat/getMembershipJoinedAt";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { getClubMembership } from "@runapace/shared/middleware/requireClubMember";
import { badRequest, errorJson, json } from "@runapace/shared/middleware/http";
import { decodeCursor, encodeCursor } from "@runapace/shared/utils/cursor";
import { signPublicMediaUrl } from "@runapace/shared/services/publicMediaService";

const chunk = <T,>(arr: T[], size: number) => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const activeCheck = await requireActiveUser(event, authed.userId);
    if (activeCheck && "statusCode" in activeCheck) return activeCheck;

    const clubId = event.pathParameters?.clubId;
    const userId = authed.userId;

    if (!clubId) return badRequest("Missing clubId", event);
    if (!userId) return badRequest("Missing user", event);

    const bucket = process.env.UPLOAD_BUCKET;
    if (!bucket) {
      return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);
    }

    const member = await getClubMembership(clubId, userId);
    if (!member) return badRequest("Membership not found", event);

    if (member.status && String(member.status).toUpperCase() !== "ACTIVE") {
      return badRequest("Membership inactive", event);
    }

    const joinedAt = getMembershipJoinedAt(member);

    const qs = event.queryStringParameters || {};
    const limit = Math.min(Math.max(Number(qs.limit || 30), 1), 50);
    const cursor = decodeCursor(qs.cursor);

    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUB_CHAT_TABLE_NAME!,
        KeyConditionExpression: "PK = :pk AND SK >= :fromSk",
        ExpressionAttributeValues: {
          ":pk": clubChatPK(clubId),
          ":fromSk": clubChatMessageSK(joinedAt, "")
        },
        ExclusiveStartKey: cursor,
        Limit: limit,
        ScanIndexForward: false
      })
    );

    const rawItems = (res.Items || []).reverse();

    const senderIds = Array.from(
      new Set(
        rawItems
          .filter((m: any) => m.senderId)
          .map((m: any) => String(m.senderId))
      )
    );

    const usersById: Record<string, any> = {};

    for (const batch of chunk(senderIds, 100)) {
      const usersRes = await ddb.send(
        new BatchGetCommand({
          RequestItems: {
            [process.env.USERS_TABLE!]: {
              Keys: batch.map((id) => ({ PK: userPK(id) }))
            }
          }
        })
      );

      const users = (usersRes.Responses?.[process.env.USERS_TABLE!] || []) as any[];
      for (const u of users) {
        const id = u.userId ?? String(u.PK || "").replace(/^USER#/, "");
        usersById[String(id)] = u;
      }
    }

    const items = await Promise.all(
      rawItems.map(async (m: any) => {
        const u = usersById[String(m.senderId)];

        const senderAvatarKey =
          typeof m.senderAvatarKey === "string" && m.senderAvatarKey.trim()
            ? m.senderAvatarKey.trim()
            : typeof u?.avatarKey === "string" && u.avatarKey.trim()
            ? u.avatarKey.trim()
            : null;

        const senderAvatarUrl = senderAvatarKey
          ? await signPublicMediaUrl(bucket, senderAvatarKey)
          : null;

        return {
          ...m,
          senderAvatarKey,
          senderAvatarUrl
        };
      })
    );

    return json(
      200,
      {
        ok: true,
        items,
        nextCursor: res.LastEvaluatedKey ? encodeCursor(res.LastEvaluatedKey) : null
      },
      event
    );
  } catch (err: any) {
    return errorJson(
      500,
      "INTERNAL_SERVER_ERROR",
      err?.message || "Failed to list messages",
      event
    );
  }
};