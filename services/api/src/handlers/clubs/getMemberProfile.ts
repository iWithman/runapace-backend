import { BatchGetCommand, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { clubMembersGsiPK, clubPK, userPK } from "../../../../shared/src/db/keys";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { errorJson, json, notFound } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { signPublicMediaUrl } from "../../../../src/services/publicMediaService";

type Role = "owner" | "admin" | "editor" | "moderator" | "member" | "none";

const roleRank: Record<string, number> = {
  owner: 0,
  admin: 1,
  editor: 2,
  moderator: 3,
  member: 4
};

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

  const targetUserId = event.pathParameters?.userId as string;
  if (!targetUserId) return errorJson(400, "BAD_REQUEST", "Missing userId", event);

  const bucket = process.env.UPLOAD_BUCKET;
  if (!bucket) {
    return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);
  }

  const userRes = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(targetUserId) },
      ProjectionExpression:
        "userId, bibId, displayName, avatarKey, about, pace, runTypes, availability, homeCity, createdAt, #status, profileVisibility",
      ExpressionAttributeNames: { "#status": "status" }
    })
  );

  if (!userRes.Item) return notFound("User not found", event);

  const u: any = userRes.Item;
  if ((u.status ?? "active") !== "active") {
    return notFound("User not found", event);
  }

  const visibility = u.profileVisibility ?? "public";
  if (visibility === "private") return notFound("User not found", event);

  const clubsRes = await ddb.send(
    new QueryCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": clubMembersGsiPK(targetUserId) },
      Limit: 200
    })
  );

  const rawMemberships = (clubsRes.Items || []).filter(
    (m: any) => (m.status ?? "active") === "active"
  );

  const clubs = rawMemberships
    .map((m: any) => ({
      clubId: m.clubId ?? null,
      role: (m.role as Role) ?? "member",
      joinedAt: m.joinedAt ?? null,
      name: m.clubName ?? null,
      imageKey: m.clubImageKey ?? null,
      imageUrl: null as string | null
    }))
    .filter((c: any) => !!c.clubId);

  const missing = clubs.filter((c: any) => !c.name || !c.imageKey);
  if (missing.length) {
    const keys = missing.map((c: any) => ({ PK: clubPK(String(c.clubId)) }));
    const clubsById: Record<string, any> = {};

    for (const batch of chunk(keys, 100)) {
      const batchRes = await ddb.send(
        new BatchGetCommand({
          RequestItems: {
            [process.env.CLUBS_TABLE!]: {
              Keys: batch
            }
          }
        })
      );

      const got = (batchRes.Responses?.[process.env.CLUBS_TABLE!] || []) as any[];
      for (const club of got) {
        clubsById[String(club.clubId)] = club;
      }
    }

    for (const c of clubs) {
      if (c.name && c.imageKey) continue;
      const full = clubsById[String(c.clubId)];
      if (full) {
        c.name = c.name ?? full.name ?? null;
        c.imageKey = c.imageKey ?? full.imageKey ?? null;
      }
    }
  }

  const clubsWithUrls = await Promise.all(
    clubs.map(async (c: any) => ({
      ...c,
      imageUrl: await signPublicMediaUrl(bucket, c.imageKey)
    }))
  );

  clubsWithUrls.sort((a: any, b: any) => {
    const ra = roleRank[String(a.role ?? "member")] ?? 99;
    const rb = roleRank[String(b.role ?? "member")] ?? 99;
    if (ra !== rb) return ra - rb;
    return String(a.name ?? "").localeCompare(String(b.name ?? ""));
  });

  const avatarUrl = await signPublicMediaUrl(bucket, u.avatarKey);

  return json(
    200,
    {
      member: {
        userId: targetUserId,
        bibId: u.bibId ?? null,
        displayName: u.displayName ?? null,
        avatarKey: u.avatarKey ?? null,
        avatarUrl,
        about: u.about ?? null,
        pace: u.pace ?? null,
        runTypes: u.runTypes ?? [],
        availability: u.availability ?? [],
        homeCity: u.homeCity ?? null,
        joinedAt: u.createdAt ?? null,
        clubs: clubsWithUrls,
        email: null,
        phoneNumber: null
      }
    },
    event
  );
};