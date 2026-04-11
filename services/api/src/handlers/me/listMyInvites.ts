import { QueryCommand, BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { inviteEmailGsiPK, clubPK, userPK } from "../../../../shared/src/db/keys";
import { decodeCursor, encodeCursor } from "../../../../src/utils/cursor";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { json, badRequest, errorJson } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { signPublicMediaUrl } from "../../../../src/services/publicMediaService";

const chunk = <T,>(arr: T[], size: number) => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

const toInviteDto = async (
  i: any,
  club: any,
  inviter: any,
  bucket: string
) => ({
  inviteId: i.inviteId,
  clubId: i.clubId,
  role: i.role,
  status: i.status,
  createdAt: i.createdAt,
  expiresAt: i.expiresAt,
  club: {
    clubId: i.clubId,
    name: club?.name ?? null,
    homeCity: club?.homeCity ?? club?.city ?? null,
    imageKey: club?.imageKey ?? null,
    imageUrl: await signPublicMediaUrl(bucket, club?.imageKey ?? null)
  },
  invitedBy: {
    userId: i.createdByUserId ?? null,
    displayName: inviter?.displayName ?? null,
    avatarKey: inviter?.avatarKey ?? null,
    avatarUrl: await signPublicMediaUrl(bucket, inviter?.avatarKey ?? null)
  }
});

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const email = authed.email?.toLowerCase();
    if (!email) return badRequest("Missing email claim on token", event);

    const bucket = process.env.UPLOAD_BUCKET;
    if (!bucket) {
      return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);
    }

    const limit = Math.min(Number(event.queryStringParameters?.limit || 20), 50);
    const cursor = decodeCursor(event.queryStringParameters?.cursor);

    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUB_INVITES_TABLE!,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": inviteEmailGsiPK(email) },
        Limit: limit,
        ExclusiveStartKey: cursor
      })
    );

    const invites = (res.Items || []).filter((i: any) => i.status === "pending");

    const clubIds = Array.from(new Set(invites.map((i: any) => i.clubId).filter(Boolean)));
    const inviterIds = Array.from(new Set(invites.map((i: any) => i.createdByUserId).filter(Boolean)));

    const clubsById: Record<string, any> = {};
    for (const group of chunk(clubIds, 100)) {
      const r = await ddb.send(
        new BatchGetCommand({
          RequestItems: {
            [process.env.CLUBS_TABLE!]: {
              Keys: group.map((clubId) => ({ PK: clubPK(clubId) }))
            }
          }
        })
      );
      const clubs = (r.Responses?.[process.env.CLUBS_TABLE!] || []) as any[];
      for (const c of clubs) clubsById[c.clubId] = c;
    }

    const usersById: Record<string, any> = {};
    for (const group of chunk(inviterIds, 100)) {
      const r = await ddb.send(
        new BatchGetCommand({
          RequestItems: {
            [process.env.USERS_TABLE!]: {
              Keys: group.map((userId) => ({ PK: userPK(userId) }))
            }
          }
        })
      );
      const users = (r.Responses?.[process.env.USERS_TABLE!] || []) as any[];
      for (const u of users) usersById[u.userId] = u;
    }

    const items = await Promise.all(
      invites.map((i: any) =>
        toInviteDto(i, clubsById[i.clubId] || null, usersById[i.createdByUserId] || null, bucket)
      )
    );

    return json(
      200,
      {
        items,
        nextCursor: encodeCursor(res.LastEvaluatedKey)
      },
      event
    );
  } catch (err: any) {
    console.error("listMyInvites error", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to list invites", event);
  }
};