import { QueryCommand, BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { json, errorJson } from "@runapace/shared/middleware/http";
import { clubMembersGsiPK, clubPK } from "@runapace/shared/db/keys";
import { decodeCursor, encodeCursor, parseLimit } from "@runapace/shared/utils/cursor";
import { chunk } from "@runapace/shared/utils/batch";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { signPublicMediaUrl } from "@runapace/shared/services/publicMediaService";

function parseClubIdFromClubSk(sk: string) {
  return sk?.startsWith("CLUB#") ? sk.slice("CLUB#".length) : sk;
}


export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const limit = parseLimit(event?.queryStringParameters?.limit, 20, 50);
    const cursor = decodeCursor(event?.queryStringParameters?.cursor);

    const q = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUB_MEMBERS_TABLE!,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: {
          ":pk": clubMembersGsiPK(authed.userId)
        },
        Limit: limit,
        ExclusiveStartKey: cursor
      })
    );

    const memberships = ((q.Items ?? []) as any[]).filter(
      (m) => (m.status ?? "active") === "active"
    );

    const clubIds = Array.from(
      new Set(
        memberships
          .map((m) => {
            if (m.clubId) return String(m.clubId);
            const sk = m.GSI1SK || m.SK;
            return String(parseClubIdFromClubSk(sk));
          })
          .filter(Boolean)
      )
    );

    const clubMap = new Map<string, any>();

    for (const group of chunk(clubIds, 100)) {
      const res = await ddb.send(
        new BatchGetCommand({
          RequestItems: {
            [process.env.CLUBS_TABLE!]: {
              Keys: group.map((clubId) => ({ PK: clubPK(clubId) }))
            }
          }
        })
      );

      const clubs = (res.Responses?.[process.env.CLUBS_TABLE!] ?? []) as any[];
      for (const c of clubs) {
        const id = String(c.clubId ?? c.PK?.replace("CLUB#", ""));
        if (id) clubMap.set(id, c);
      }
    }

    const bucket = process.env.UPLOAD_BUCKET!;
    const items = (
      await Promise.all(
        memberships.map(async (m) => {
          const clubId = String(m.clubId || parseClubIdFromClubSk(m.GSI1SK || m.SK));
          const club = clubMap.get(clubId);
          if (!club) return null;

          const imageUrl = await signPublicMediaUrl(bucket, club.imageKey);

          return {
            clubId,
            name: club.name ?? null,
            homeCity: club.homeCity ?? club.city ?? null,
            imageKey: club.imageKey ?? null,
            imageUrl,
            status: club.status ?? "active",
            deleteStatus: club.deleteStatus ?? null,
            deletedAt: club.deletedAt ?? null,
            purgeAt: club.purgeAt ?? null,
            memberCount: club.memberCount ?? 0,
            myRole: m.role ?? "member"
          };
        })
      )
    ).filter(Boolean);

    return json(
      200,
      {
        items,
        nextCursor: encodeCursor(q.LastEvaluatedKey)
      },
      event
    );
  } catch (err: any) {
    console.error("listMyClubs error", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to list my clubs", event);
  }
};
