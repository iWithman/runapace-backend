import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { json, errorJson, notFound } from "@runapace/shared/middleware/http";
import { clubPK, clubMembersPK, clubMembersSK } from "@runapace/shared/db/keys";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";

type Role = "owner" | "admin" | "editor" | "moderator" | "member" | "none";

function canPost(role: Role, allowMemberPosts: boolean) {
  if (role === "owner" || role === "admin" || role === "editor" || role === "moderator") return true;
  if (role === "member" && allowMemberPosts) return true;
  return false;
}

function canInvite(role: Role) {
  return role === "owner" || role === "admin";
}

function canManageMembers(role: Role) {
  return role === "owner" || role === "admin";
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event?.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const clubRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) },
      })
    );
    const club = clubRes.Item as any;
    if (!club) return notFound("Club not found", event);

    const memRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUB_MEMBERS_TABLE!,
        Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(authed.userId) },
      })
    );

    const membership = memRes.Item as any | undefined;
    const role: Role = (membership?.role as Role) ?? "none";
    const isMember = role !== "none";
    const allowMemberPosts = !!club.allowMemberPosts;

    return json(
      200,
      {
        clubId,
        isMember,
        role,
        canPost: canPost(role, allowMemberPosts),
        canManageMembers: canManageMembers(role),
        canInvite: canInvite(role),
        allowMemberPosts,
        chatJoinedAt: membership?.chatJoinedAt ?? null,
        chatNotificationsEnabled: membership?.chatNotificationsEnabled ?? false,
      },
      event
    );
  } catch (err) {
    console.error("getMembership error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to load membership", event);
  }
};