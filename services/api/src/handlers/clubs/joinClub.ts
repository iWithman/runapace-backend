import { GetCommand, PutCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { json, errorJson, notFound, badRequest } from "@runapace/shared/middleware/http";
import {
  clubPK,
  clubMembersPK,
  clubMembersSK,
  clubMembersGsiPK,
  clubMembersGsiSK,
  clubMembersGsiPK as clubMembersGsiPk, 
  userPK,
  clubFeedPK
} from "@runapace/shared/db/keys";
import { nowISO } from "@runapace/shared/utils/now";

import { listClubAdminUserIds } from "@runapace/shared/services/listClubAdminUserIds";
import { buildNotification, fanoutNotificationsAndMaybePush } from "@runapace/shared/services/notificationService";
import { actorLabel } from "@runapace/shared/lib/actorLabel";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";

const invitePK = (clubId: string) => `CLUB#${clubId}`;
const inviteEmailSK = (emailLower: string) => `EMAIL#${emailLower}`;

const lower = (s?: string | null) => (s || "").trim().toLowerCase();
const bibNorm = (s?: string | null) => (s || "").replace(/[^\d]/g, "").trim();

const MEMBER_ACTIVITY_TYPES = new Set([
  "new_member",
  "member_joined",
  "invite_accepted",
  "join_request_accepted"
]);

async function findMemberJoinActivity(clubId: string, userId: string) {
  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.CLUB_FEED_TABLE!,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: {
        ":pk": clubFeedPK(clubId),
        ":sk": "ACT#"
      },
      ScanIndexForward: false,
      Limit: 100
    })
  );

  return (res.Items || []).find((x: any) => {
    const type = String(x?.type || "").toLowerCase();
    if (!MEMBER_ACTIVITY_TYPES.has(type)) return false;

    const subjectUserId =
      x?.joinedUserId ||
      x?.memberUserId ||
      x?.subjectUserId ||
      x?.targetUserId ||
      x?.userId ||
      null;

    return String(subjectUserId) === String(userId);
  });
}

async function upsertMemberJoinActivity(
  clubId: string,
  userId: string,
  displayName: string,
  avatarKey: string | null
) {
  const existing = await findMemberJoinActivity(clubId, userId);
  const now = new Date().toISOString();

  if (existing?.PK && existing?.SK) {
    await ddb.send(
      new UpdateCommand({
        TableName: process.env.CLUB_FEED_TABLE!,
        Key: {
          PK: existing.PK,
          SK: existing.SK
        },
        UpdateExpression: `
          SET isActive = :true,
              leftAt = :null,
              joinedAt = :now,
              updatedAt = :now,
              actorDisplayName = :name,
              actorAvatarKey = :avatar
        `,
        ExpressionAttributeValues: {
          ":true": true,
          ":null": null,
          ":now": now,
          ":name": displayName,
          ":avatar": avatarKey ?? null
        }
      })
    );

    return;
  }

  const activityId = `member_joined:${clubId}:${userId}`;

  await ddb.send(
    new PutCommand({
      TableName: process.env.CLUB_FEED_TABLE!,
      Item: {
        PK: clubFeedPK(clubId),
        SK: `ACT#${now}#${activityId}`,
        activityId,
        type: "member_joined",
        clubId,
        userId,
        actorUserId: userId,
        actorDisplayName: displayName,
        actorAvatarKey: avatarKey ?? null,
        joinedAt: now,
        isActive: true,
        createdAt: now,
        updatedAt: now
      }
    })
  );
}

async function notifyAdminsNewMember(params: {
  clubId: string;
  clubName: string | null;
  actorUserId: string;
  actorEmail: string | null;
  actorDisplayName: string | null;
}) {
  const adminIds = await listClubAdminUserIds(params.clubId);
  const recipients = adminIds.filter((id) => id && id !== params.actorUserId);
  if (!recipients.length) return;

  const actor = {
    displayName: params.actorDisplayName ?? null,
    email: params.actorEmail ?? null
  };
  const label = actorLabel(actor);
  const clubName = params.clubName ?? "the club";

  const items = recipients.map((userId) =>
    buildNotification({
      userId,
      actorUserId: params.actorUserId,
      actor,
      type: "NEW_MEMBER",
      title: "New member",
      message: `${label} joined ${clubName}`,
      clubId: params.clubId,
      entity: { kind: "member", id: params.actorUserId },
      route: `/clubs/${params.clubId}/members/${params.actorUserId}`,
      metadata: { clubId: params.clubId, userId: params.actorUserId, action: "joined" }
    })
  );

  await fanoutNotificationsAndMaybePush(
    items.map((n) => ({
      ...n,
      push: { ...(n.push ?? {}), shouldSend: true }
    }))
  );
}

function isDeletingClub(club: any) {
  return club?.deleteStatus === "pending_delete";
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

    if (isDeletingClub(club)) {
      return errorJson(409, "CLUB_DELETING", "This club is being deleted", event);
    }

    const meRes = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) }
      })
    );
    const me = meRes.Item as any | undefined;

    const emailLower = authed.email?.toLowerCase();
    if (!emailLower) return badRequest("Missing email claim on token", event);

    const inviteRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUB_INVITES_TABLE!,
        Key: { PK: invitePK(clubId), SK: inviteEmailSK(emailLower) }
      })
    );
    const invite = inviteRes.Item as any | undefined;
    const hasPendingInvite = !!invite && invite.status === "pending";

    const now = nowISO();

    const displayName = me?.displayName ?? null;
    const displayNameLower = lower(displayName);

    const homeCity = me?.homeCity ?? null;
    const homeCityLower = lower(homeCity);

    const avatarKey = me?.avatarKey ?? null;
    const avatarUrl = me?.avatarUrl ?? null;

    const bibId = me?.bibId ?? null;
    const bibNormalized = bibNorm(bibId != null ? String(bibId) : "");

    const clubName = club?.name ?? null;
    const clubImageKey = club?.imageKey ?? null;
    const clubImageUrl = club?.imageUrl ?? null;

    // ---- GSIs
    const gsi1pk = clubMembersGsiPK(authed.userId); // USER#id
    const gsi1sk = clubMembersGsiSK(clubId);        // CLUB#id

    const gsi2pk = clubPK(clubId); // CLUB#clubId
    const gsi2sk = `NAME#${displayNameLower || "unknown"}#USER#${authed.userId}`;

    const gsi3pk = `${clubPK(clubId)}#CITY#${homeCityLower || "unknown"}`;
    const gsi3sk = `NAME#${displayNameLower || "unknown"}#USER#${authed.userId}`;

    const gsi4pk = clubPK(clubId);
    const gsi4sk = `BIB#${bibNormalized || "none"}#USER#${authed.userId}`;

    const memberKey = { PK: clubMembersPK(clubId), SK: clubMembersSK(authed.userId) };

    const makeMemberItem = (role: string) => ({
      ...memberKey,

      clubId,
      userId: authed.userId,
      role,
      status: "active",
      joinedAt: now,

      clubName,
      clubImageKey,
      clubImageUrl,

      displayName,
      displayNameLower,
      homeCity,
      homeCityLower,
      avatarKey,
      avatarUrl,
      bibId,
      bibNormalized,

      GSI1PK: gsi1pk,
      GSI1SK: gsi1sk,

      GSI2PK: gsi2pk,
      GSI2SK: gsi2sk,

      GSI3PK: gsi3pk,
      GSI3SK: gsi3sk,

      GSI4PK: gsi4pk,
      GSI4SK: gsi4sk,
    });

    async function reactivateExistingMembership() {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: process.env.CLUB_MEMBERS_TABLE!,
                Key: memberKey,
                UpdateExpression: "SET #status = :active, joinedAt = :t REMOVE leftAt",
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: {
                  ":active": "active",
                  ":inactive": "inactive",
                  ":t": now
                },
                ConditionExpression:
                  "attribute_exists(PK) AND attribute_exists(SK) AND #status = :inactive"
              }
            },
            {
              Update: {
                TableName: process.env.CLUBS_TABLE!,
                Key: { PK: clubPK(clubId) },
                UpdateExpression: "SET memberCount = if_not_exists(memberCount, :z) + :inc",
                ExpressionAttributeValues: { ":z": 0, ":inc": 1 },
                ConditionExpression: "attribute_exists(PK)"
              }
            }
          ]
        })
      );
    }

    async function acceptInviteIfPending() {
      if (!hasPendingInvite) return;
      try {
        await ddb.send(
          new UpdateCommand({
            TableName: process.env.CLUB_INVITES_TABLE!,
            Key: { PK: invitePK(clubId), SK: inviteEmailSK(emailLower) },
            UpdateExpression: "SET #status = :accepted, acceptedAt = :t",
            ExpressionAttributeNames: { "#status": "status" },
            ExpressionAttributeValues: {
              ":accepted": "accepted",
              ":pending": "pending",
              ":t": now
            },
            ConditionExpression: "#status = :pending"
          })
        );
      } catch (e: any) {
        if (e?.name !== "ConditionalCheckFailedException") throw e;
      }
    }

    if (hasPendingInvite) {
      try {
        await ddb.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: process.env.CLUB_MEMBERS_TABLE!,
                  Item: makeMemberItem(invite.role ?? "member"),
                  ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
                }
              },
              {
                Update: {
                  TableName: process.env.CLUB_INVITES_TABLE!,
                  Key: { PK: invitePK(clubId), SK: inviteEmailSK(emailLower) },
                  UpdateExpression: "SET #status = :accepted, acceptedAt = :t",
                  ExpressionAttributeNames: { "#status": "status" },
                  ExpressionAttributeValues: {
                    ":accepted": "accepted",
                    ":pending": "pending",
                    ":t": now
                  },
                  ConditionExpression: "#status = :pending"
                }
              },
              {
                Update: {
                  TableName: process.env.CLUBS_TABLE!,
                  Key: { PK: clubPK(clubId) },
                  UpdateExpression: "SET memberCount = if_not_exists(memberCount, :z) + :inc",
                  ExpressionAttributeValues: { ":z": 0, ":inc": 1 },
                  ConditionExpression: "attribute_exists(PK)"
                }
              }
            ]
          })
        );

        try {
          await notifyAdminsNewMember({
            clubId,
            clubName,
            actorUserId: authed.userId,
            actorEmail: (authed as any).email ?? null,
            actorDisplayName: displayName
          });
        } catch (nerr) {
          console.error("JOIN (invite) admin notifications failed:", nerr);
        }

        return json(200, { joined: true, acceptedInvite: true }, event);
      } catch (err: any) {
        if (err?.name === "TransactionCanceledException") {
          const existing = await ddb.send(
            new GetCommand({
              TableName: process.env.CLUB_MEMBERS_TABLE!,
              Key: memberKey
            })
          );
          const m = existing.Item as any;

          if (m && (m.status ?? "active") === "inactive") {
            await reactivateExistingMembership();
            await acceptInviteIfPending();

            try {
              await notifyAdminsNewMember({
                clubId,
                clubName,
                actorUserId: authed.userId,
                actorEmail: (authed as any).email ?? null,
                actorDisplayName: displayName
              });
            } catch (nerr) {
              console.error("JOIN (reactivate+invite) admin notifications failed:", nerr);
            }

            return json(200, { joined: true, acceptedInvite: true, reactivated: true }, event);
          }

          if (m && (m.status ?? "active") === "active") {
            await acceptInviteIfPending();
            return json(200, { joined: true, acceptedInvite: true, alreadyMember: true }, event);
          }

          await acceptInviteIfPending();
          return json(200, { joined: true, acceptedInvite: true, alreadyMember: true }, event);
        }
        throw err;
      }
    }

    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: process.env.CLUB_MEMBERS_TABLE!,
                Item: makeMemberItem("member"),
                ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
              }
            },
            {
              Update: {
                TableName: process.env.CLUBS_TABLE!,
                Key: { PK: clubPK(clubId) },
                UpdateExpression: "SET memberCount = if_not_exists(memberCount, :z) + :inc",
                ExpressionAttributeValues: { ":z": 0, ":inc": 1 },
                ConditionExpression: "attribute_exists(PK)"
              }
            }
          ]
        })
      );

      try {
        await upsertMemberJoinActivity(
          clubId,
          authed.userId,
          authed.displayName ?? "Runner",
          authed.avatarKey ?? null
        );
      } catch (feedErr) {
        console.error("joinClub activity upsert failed", {
          clubId,
          userId: authed.userId,
          feedErr
        });
      }

      try {
        await notifyAdminsNewMember({
          clubId,
          clubName,
          actorUserId: authed.userId,
          actorEmail: (authed as any).email ?? null,
          actorDisplayName: displayName
        });
      } catch (nerr) {
        console.error("JOIN admin notifications failed:", nerr);
      }

      return json(200, { joined: true }, event);
    } catch (err: any) {
      if (err?.name === "TransactionCanceledException") {
        const existing = await ddb.send(
          new GetCommand({
            TableName: process.env.CLUB_MEMBERS_TABLE!,
            Key: memberKey
          })
        );
        const m = existing.Item as any;

        if (m && (m.status ?? "active") === "inactive") {
          await reactivateExistingMembership();

          try {
            await notifyAdminsNewMember({
              clubId,
              clubName,
              actorUserId: authed.userId,
              actorEmail: (authed as any).email ?? null,
              actorDisplayName: displayName
            });
          } catch (nerr) {
            console.error("JOIN (reactivate) admin notifications failed:", nerr);
          }

          return json(200, { joined: true, reactivated: true }, event);
        }

        return json(200, { joined: true, alreadyMember: true }, event);
      }
      throw err;
    }
  } catch (err: any) {
    console.error("joinClub error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to join club", event);
  }
};