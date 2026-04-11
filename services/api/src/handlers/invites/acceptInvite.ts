import { GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { json, errorJson, notFound, forbidden } from "../../../../src/middleware/http";
import {
  inviteEmailGsiPK,
  clubMembersPK,
  clubMembersSK,
  clubMembersGsiPK,
  clubMembersGsiSK,
  userPK,
  clubPK
} from "../../../../shared/src/db/keys";
import { nowISO } from "../../../../src/utils/now";
import { listClubAdminUserIds } from "../../../../src/services/listClubAdminUserIds";
import {
  buildNotification,
  createNotificationAndMaybePush,
  fanoutNotificationsAndMaybePush, // ✅ add this
} from "../../../../src/services/notificationService";
import { actorLabel } from "../../../../src/lib/actorLabel";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { putClubActivity } from "../../../../api-feed/src/services/clubFeedService";

const INVITES_TABLE = process.env.CLUB_INVITES_TABLE!;
const MEMBERS_TABLE = process.env.CLUB_MEMBERS_TABLE!;
const USERS_TABLE = process.env.USERS_TABLE!;

function normalizeEmail(s?: string | null) {
  return String(s ?? "").trim().toLowerCase();
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const inviteId = event?.pathParameters?.inviteId as string;
    if (!inviteId) return errorJson(400, "BAD_REQUEST", "Missing inviteId", event);

    const emailLower = normalizeEmail((authed as any).email);
    if (!emailLower) return errorJson(400, "BAD_REQUEST", "Missing email in token", event);

    const q = await ddb.send(
      new QueryCommand({
        TableName: INVITES_TABLE,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: {
          ":pk": inviteEmailGsiPK(emailLower)
        },
        ScanIndexForward: false,
        Limit: 50
      })
    );

    const invites = (q.Items ?? []) as any[];
    const invite = invites.find((i) => String(i.inviteId) === String(inviteId));
    if (!invite) return notFound("Invite not found", event);

    if (String(invite.emailLower) !== emailLower) {
      return forbidden("This invite is not for your account", event);
    }

    if (invite.status !== "pending") {
      return json(200, { accepted: true, alreadyHandled: true }, event);
    }

    const clubId = String(invite.clubId);
    const role = String(invite.role ?? "member");
    const joinedAt = nowISO();

    const adminIds = await listClubAdminUserIds(clubId);
    const recipients = adminIds.filter((id) => id && id !== authed.userId);

    const userRes = await ddb.send(
      new GetCommand({
        TableName: USERS_TABLE,
        Key: { PK: userPK(authed.userId) }
      })
    );
    const user = userRes.Item as any | undefined;

    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: MEMBERS_TABLE,
              Item: {
                PK: clubMembersPK(clubId),
                SK: clubMembersSK(authed.userId),

                clubId,
                userId: authed.userId,

                role,
                status: "active",
                joinedAt,

                GSI1PK: clubMembersGsiPK(authed.userId),
                GSI1SK: clubMembersGsiSK(clubId),

                displayName: user?.displayName ?? null,
                avatarKey: user?.avatarKey ?? null,
                avatarUrl: user?.avatarUrl ?? null,
                email: user?.email ?? null,
                phoneNumber: user?.phoneNumber ?? null,
                bibId: user?.bibId ?? null
              },
              ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
            }
          },
          {
            Update: {
              TableName: INVITES_TABLE,
              Key: { PK: invite.PK, SK: invite.SK },
              UpdateExpression: "SET #status = :accepted, acceptedAt = :now",
              ExpressionAttributeNames: {
                "#status": "status"
              },
              ExpressionAttributeValues: {
                ":accepted": "accepted",
                ":now": joinedAt,
                ":pending": "pending"
              },
              ConditionExpression: "#status = :pending"
            }
          }
        ]
      })
    );

    // Optional: increment club memberCount (best-effort)
    try {
      await ddb.send(
        new UpdateCommand({
          TableName: process.env.CLUBS_TABLE!,
          Key: { PK: clubPK(clubId) },
          UpdateExpression: "SET memberCount = if_not_exists(memberCount, :z) + :inc, updatedAt = :now",
          ExpressionAttributeValues: { ":z": 0, ":inc": 1, ":now": joinedAt },
          ConditionExpression: "attribute_exists(PK)"
        })
      );
    } catch (e) {
      console.error("club memberCount increment failed:", e);
    }

    // Feed activity (best-effort)
    try {
      await putClubActivity({
        clubId,
        clubName: invite.clubName ?? null,
        clubImageKey: invite.clubImageKey ?? null, // if you store it on invite; otherwise hydrate club once
        clubImageUrl: invite.clubImageUrl ?? null,
        type: "INVITE_ACCEPTED",
        createdAtISO: joinedAt,
        actorUserId: authed.userId,
        actorDisplayName: user?.displayName ?? "Runner",
        actorAvatarKey: user?.avatarKey ?? null,
        actorAvatarUrl: user?.avatarUrl ?? null,
        route: `/clubs/${clubId}/members/${authed.userId}`,
        metadata: { action: "invite_accepted", inviteId: invite.inviteId ?? null }
      });

    } catch (e) {
      console.error("club feed write failed (NEW_MEMBER):", e);
    }

    // ✅ Notifications (single inviter push + admin fanout push)
    try {
      const clubName = invite.clubName ?? "the club";

      const actor = {
        displayName: user?.displayName ?? null,
        email: (authed as any).email ?? null
      };
      const label = actorLabel(actor);

      // 1) Push to inviter (JOIN_ACCEPTED)
      const inviterUserId = invite.invitedByUserId ?? invite.createdByUserId ?? null;

      if (inviterUserId && inviterUserId !== authed.userId) {
        const notif = buildNotification({
          userId: inviterUserId,
          actorUserId: authed.userId,
          actor,
          type: "JOIN_ACCEPTED",
          title: "Invite accepted",
          message: `${label} accepted your invite to ${clubName}`,
          clubId,
          entity: { kind: "member", id: authed.userId },
          route: `/clubs/${clubId}`,
          metadata: { clubId, userId: authed.userId, action: "invite_accepted" },
          push: { shouldSend: true }, // ✅ set at build time
        });

        await createNotificationAndMaybePush(notif);
      }

      // 2) Fanout to admins (NEW_MEMBER) — in-app only unless you add NEW_MEMBER to PUSH_TYPES
      if (recipients.length) {
        const items = recipients.map((userId) =>
          buildNotification({
            userId,
            actorUserId: authed.userId,
            actor,
            type: "NEW_MEMBER",
            title: "New member",
            message: `${label} joined ${clubName}`,
            clubId,
            entity: { kind: "member", id: authed.userId },
            route: `/clubs/${clubId}/members`,
            metadata: { clubId, userId: authed.userId, action: "joined" },
            push: { shouldSend: true }, // ✅ will only actually push if NEW_MEMBER is in PUSH_TYPES
          })
        );

        await fanoutNotificationsAndMaybePush(items);
      }
    } catch (e) {
      console.error("ACCEPT_INVITE notifications failed:", e);
    }

    return json(200, { accepted: true, clubId, role }, event);
  } catch (err: any) {
    console.error("acceptInvite error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to accept invite", event);
  }
};
