import { BatchGetCommand, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { clubMembersGsiPK, clubPK, userPK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { errorJson, json, notFound } from "../../middleware/http";
import { requireActiveUser } from "../../middleware/requireActiveUser";

type Role = "owner" | "admin" | "editor" | "moderator" | "member" | "none";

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
  if (!targetUserId) {
    return errorJson(400, "BAD_REQUEST", "Missing userId", event);
  }

  const userRes = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(targetUserId) }
    })
  );

  if (!userRes.Item) return notFound("User not found", event);
  const u: any = userRes.Item;
  
  const userStatus = u?.status ?? "active";
  if (userStatus !== "active") return null;

  const status = u.status ?? "active";
  if (status !== "active") return notFound("User not found", event);


  const visibility = u.profileVisibility ?? "public";
  if (visibility === "private") {
    return notFound("User not found", event);
  }

  const membershipsRes = await ddb.send(
    new QueryCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: {
        ":pk": clubMembersGsiPK(targetUserId)
      },
      Limit: 200
    })
  );

  const memberships = (membershipsRes.Items || []) as any[];

  const clubIds = Array.from(
    new Set(
      memberships
        .map((m) => String(m.clubId ?? ""))
        .filter(Boolean)
    )
  );

  const clubsById: Record<string, any> = {};

  for (const batch of chunk(clubIds, 100)) {
    const keys = batch.map((clubId) => ({ PK: clubPK(clubId) }));

    const batchRes = await ddb.send(
      new BatchGetCommand({
        RequestItems: {
          [process.env.CLUBS_TABLE!]: {
            Keys: keys
          }
        }
      })
    );

    const clubs = (batchRes.Responses?.[process.env.CLUBS_TABLE!] || []) as any[];
    for (const c of clubs) clubsById[String(c.clubId)] = c;
  }

  const clubs = memberships
    .map((m) => {
      const clubId = m.clubId ?? null;
      if (!clubId) return null;

      const club = clubsById[String(clubId)] ?? null;

      if (!club) return null;

      // If you want to hide private clubs from public profiles:
      // if ((club.visibility ?? "public") === "private") return null;

      return {
        clubId: String(clubId),
        name: club?.name ?? null,
        imageKey: club?.imageKey ?? null,
        role: (m.role as Role) ?? "member"
      };
    })
    .filter(Boolean);

  return json(
    200,
    {
      member: {
        userId: targetUserId,
        bibId: u.bibId ?? null,
        displayName: u.displayName ?? null,
        avatarKey: u.avatarKey ?? null,
        about: u.about ?? null,
        pace: u.pace ?? null,
        runTypes: u.runTypes ?? [],
        availability: u.availability ?? [],
        homeCity: u.homeCity ?? null,
        joinedAt: u.createdAt ?? null,
        clubs,

        // privacy: never expose these globally
        email: null,
        phoneNumber: null
      }
    },
    event
  );
};
