import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { clubMembersPK, clubMembersSK, clubPK, userPK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { errorJson, forbidden, json, notFound } from "../../middleware/http";

type Role = "owner" | "admin" | "editor" | "moderator" | "member" | "none";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const clubId = event.pathParameters?.clubId as string;
  const targetUserId = event.pathParameters?.userId as string;

  if (!clubId || !targetUserId) {
    return errorJson(400, "BAD_REQUEST", "Missing clubId/userId", event);
  }

  const clubRes = await ddb.send(
    new GetCommand({
      TableName: process.env.CLUBS_TABLE!,
      Key: { PK: clubPK(clubId) }
    })
  );
  if (!clubRes.Item) return notFound("Club not found", event);

  const requesterMem = await ddb.send(
    new GetCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(authed.userId) }
    })
  );

  const requesterRole: Role = (requesterMem.Item?.role as Role) ?? "none";
  if (requesterRole === "none") return forbidden("Members only", event);

  const targetMem = await ddb.send(
    new GetCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(targetUserId) }
    })
  );
  if (!targetMem.Item) return notFound("Member not found", event);

  const userRes = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(targetUserId) }
    })
  );
  if (!userRes.Item) return notFound("User not found", event);

  const u: any = userRes.Item;

  const isAdminViewer = requesterRole === "owner" || requesterRole === "admin";

  const showEmail = u.showEmail === true;
  const showPhoneNumber = u.showPhoneNumber === true;

  const email = u.emailCached ?? null;
  const phoneNumber = u.phoneNumberCached ?? null;

  return json(
    200,
    {
      member: {
        clubId,
        userId: targetUserId,
        role: targetMem.Item.role,
        status: targetMem.Item.status ?? "active",
        joinedAt: targetMem.Item.joinedAt ?? null,

        bibId: u.bibId ?? null,
        displayName: u.displayName ?? null,
        avatarKey: u.avatarKey ?? null,
        about: u.about ?? null,
        pace: u.pace ?? null,
        runTypes: u.runTypes ?? [],
        availability: u.availability ?? [],
        homeCity: u.homeCity ?? null,

        showEmail,
        showPhoneNumber,
        email: isAdminViewer ? email : showEmail ? email : null,
        phoneNumber: isAdminViewer ? phoneNumber : showPhoneNumber ? phoneNumber : null
      }
    },
    event
  );
};
