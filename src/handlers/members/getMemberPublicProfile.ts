import { BatchGetCommand, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { clubMembersGsiPK, clubPK, userPK } from "../../db/keys";
import { errorJson, json, notFound } from "../../middleware/http";

type Role = "owner" | "admin" | "editor" | "moderator" | "member" | "none";

const chunk = <T,>(arr: T[], size: number) => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

export const handler = async (event: any) => {
  try {
    const targetUserId = String(event.pathParameters?.userId ?? "").trim();
    if (!targetUserId) return errorJson(400, "BAD_REQUEST", "Missing userId", event);

    const userRes = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(targetUserId) }
      })
    );

    if (!userRes.Item) return notFound("User not found", event);

    const u: any = userRes.Item;

    // Hide pending_delete/disabled/purged users from public profiles
    if ((u.status ?? "active") !== "active") return notFound("User not found", event);

    // Hide private profiles
    const visibility = u.profileVisibility ?? "public";
    if (visibility === "private") return notFound("User not found", event);

    // clubs (based on memberships)
    const membershipsRes = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUB_MEMBERS_TABLE!,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": clubMembersGsiPK(targetUserId) },
        Limit: 200
      })
    );

    const memberships = ((membershipsRes.Items || []) as any[]).filter(
      (m) => (m.status ?? "active") === "active"
    );

    const clubIds = Array.from(
      new Set(memberships.map((m) => String(m.clubId ?? "")).filter(Boolean))
    );

    const clubsById: Record<string, any> = {};

    for (const batch of chunk(clubIds, 100)) {
      const keys = batch.map((clubId) => ({ PK: clubPK(clubId) }));

      const batchRes = await ddb.send(
        new BatchGetCommand({
          RequestItems: {
            [process.env.CLUBS_TABLE!]: { Keys: keys }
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

        const club = clubsById[String(clubId)];
        if (!club) return null;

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

          // ✅ public: do not expose
          email: null,
          phoneNumber: null
        }
      },
      event
    );
  } catch (err) {
    console.error("getMemberPublicProfile error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to load member profile", event);
  }
};
