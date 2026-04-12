import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { nanoid } from "nanoid";
import { ddb } from "@runapace/shared/db/dynamo";
import {
  invitePK,
  inviteEmailSK,
  inviteEmailGsiPK,
  inviteEmailGsiSK,
  clubMembersPK,
  clubMembersSK,
  clubPK,
  userPK
} from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { forbidden, json, conflict, errorJson, notFound } from "@runapace/shared/middleware/http";
import { validateBody } from "@runapace/shared/middleware/validate";
import { createInviteSchema } from "@runapace/shared/schemas/invite.schema";
import { requirePermission } from "@runapace/shared/services/authzService";
import { nowISO } from "@runapace/shared/utils/now";

import { buildNotification, createNotificationAndMaybePush } from "@runapace/shared/services/notificationService";
import { actorLabel } from "@runapace/shared/lib/actorLabel";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { requireProForAdmin } from "@runapace/shared/middleware/adminGate";
import { getClubById } from "@runapace/shared/middleware/requireClubOwner";
import { getSubscriptionOrDefault } from "../billing/subscriptionRepo";
import { putClubActivity } from "../../../../api-feed/src/services/clubFeedService";

const getUserIdFromUserItem = (item: any): string | null => {
  const direct = String(item?.userId ?? "").trim();
  if (direct) return direct;

  const pk = String(item?.PK ?? "").trim();
  if (pk.startsWith("USER#")) return pk.slice(5);

  return null;
};

const findUserByEmailLower = async (emailLower: string) => {
  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.USERS_TABLE!,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: {
        ":pk": `EMAIL#${emailLower}`
      },
      Limit: 1
    })
  );

  return (res.Items || [])[0] as any | undefined;
};

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const authz = await requirePermission(clubId, authed.userId, "manage");
    if (!authz.ok) return forbidden("Requires owner/admin", event);

    const body = await validateBody(event, createInviteSchema);
    if ((body as any).statusCode) return body;

    const currentClub = await getClubById(clubId);
    if (!currentClub) return notFound("Club not found", event);

    const sub = await getSubscriptionOrDefault(clubId, currentClub.ownerUserId);

    if (sub.plan === "free" && body.role !== "member") {
      return forbidden("Upgrade to Pro to invite admins/editors/moderators", event);
    }

    if (body.role === "admin") {
      const gate = await requireProForAdmin(clubId, event);
      if (gate) return gate;
    }

    const createdAt = nowISO();
    const emailLower = body.email.toLowerCase();

    const clubRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) }
      })
    );
    const club = clubRes.Item as any;
    if (!club) return notFound("Club not found", event);

    const inviterRes = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) }
      })
    );
    const inviter = inviterRes.Item as any | undefined;

    const existingInvite = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUB_INVITES_TABLE!,
        Key: { PK: invitePK(clubId), SK: inviteEmailSK(emailLower) },
      })
    );

    if (existingInvite.Item && existingInvite.Item.status === "pending") {
      const i: any = existingInvite.Item;
      const errorResponse = {
        error: "CONFLICT",
        message: "Invite already pending for this email",
        invite: {
          inviteId: i.inviteId ?? null,
          clubId: i.clubId ?? clubId,
          role: i.role ?? null,
          status: i.status ?? "pending",
          createdAt: i.createdAt ?? null,
          expiresAt: i.expiresAt ?? null,
          club: {
            clubId: i.clubId ?? clubId,
            name: i.clubName ?? null,
            homeCity: i.homeCity ?? null,
            imageKey: i.clubImageKey ?? null,
            imageUrl: i.clubImageUrl ?? null
          },
          invitedBy: {
            userId: i.invitedByUserId ?? i.createdByUserId ?? null,
            displayName: i.invitedByDisplayName ?? null,
            avatarKey: i.invitedByAvatarKey ?? null,
            avatarUrl: i.invitedByAvatarUrl ?? null
          }
        }
      };
      return json(409, errorResponse, event);
    }

    const invitedUser = await findUserByEmailLower(emailLower);
    const invitedUserId = getUserIdFromUserItem(invitedUser);

    if (invitedUserId) {
      const mem = await ddb.send(
        new GetCommand({
          TableName: process.env.CLUB_MEMBERS_TABLE!,
          Key: {
            PK: clubMembersPK(clubId),
            SK: clubMembersSK(invitedUserId)
          }
        })
      );

      if (mem.Item) {
        return conflict("That user is already a member of this club", event);
      }
    }

    const inviteId = nanoid();

    await ddb.send(
      new PutCommand({
        TableName: process.env.CLUB_INVITES_TABLE!,
        Item: {
          PK: invitePK(clubId),
          SK: inviteEmailSK(emailLower),

          inviteId,
          clubId,
          emailLower,
          role: body.role,
          status: "pending",
          createdAt,
          expiresAt: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 14,

          GSI1PK: inviteEmailGsiPK(emailLower),
          GSI1SK: inviteEmailGsiSK(createdAt),

          createdByUserId: authed.userId,

          clubName: club.name ?? null,
          homeCity: club.homeCity ?? club.city ?? null,
          clubImageKey: club.imageKey ?? null,
          clubImageUrl: club.imageUrl ?? null,

          invitedByUserId: authed.userId,
          invitedByDisplayName: inviter?.displayName ?? null,
          invitedByAvatarKey: inviter?.avatarKey ?? null,
          invitedByAvatarUrl: inviter?.avatarUrl ?? null
        }
      })
    );

     try {
       await putClubActivity({
        clubId,
        clubName: club?.name ?? null,
        clubImageKey: club?.imageKey ?? null,
        clubImageUrl: club?.imageUrl ?? null,
        type: "INVITE_SENT",
        createdAtISO: createdAt,
        actorUserId: authed.userId,
        actorDisplayName: inviter?.displayName ?? "Runner",
        actorAvatarKey: inviter?.avatarKey ?? null,
        actorAvatarUrl: inviter?.avatarUrl ?? null,
        route: `/clubs/${clubId}/members`,
        metadata: {
          action: "invite_sent",
          inviteId: inviteId ?? null,
          invitedEmail: body.email ?? null
        }
      });

     } catch (e) {
       console.error("club feed write failed (NEW_MEMBER):", e);
     }

    if (invitedUserId && invitedUserId !== authed.userId) {
      try {
        const actor = {
          displayName: inviter?.displayName ?? null,
          email: (authed as any).email ?? null
        };

        const label = actorLabel(actor);
        const clubName = club?.name ?? "a club";

        const notif = buildNotification({
          userId: invitedUser,
          actorUserId: authed.userId,
          actor,
          type: "CLUB_INVITE",
          title: "Club invite",
          message: `${label} invited you to ${clubName}`,
          clubId,
          entity: { kind: "invite", id: inviteId },
          route: "/(tabs)/invites",
          metadata: { clubId, inviteId }
        });

        await createNotificationAndMaybePush({
          ...notif,
          push: { ...(notif.push ?? {}), shouldSend: true }
        });

        console.log("CLUB_INVITE notification created for", invitedUser.userId);
      } catch (err) {
        console.error("CLUB_INVITE notification failed:", err);
      }
    } else {
      console.log("Invitee not registered (no userId) or invitee is inviter; skipping in-app notification");
    }

    return json(201, { inviteId }, event);
  } catch (err) {
    console.error("createInvite error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to create invite", event);
  }
};
