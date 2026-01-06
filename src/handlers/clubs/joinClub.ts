import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { json, errorJson, notFound, badRequest } from "../../middleware/http";
import {
  clubPK,
  clubMembersPK,
  clubMembersSK,
  clubMembersGsiPK,
  clubMembersGsiSK
} from "../../db/keys";
import { nowISO } from "../../utils/now";

const invitePK = (clubId: string) => `CLUB#${clubId}`;
const inviteEmailSK = (emailLower: string) => `EMAIL#${emailLower}`;

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const clubId = event?.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const clubRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) }
      })
    );
    if (!clubRes.Item) return notFound("Club not found", event);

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

    if (hasPendingInvite) {
      try {
        await ddb.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: process.env.CLUB_MEMBERS_TABLE!,
                  Item: {
                    PK: clubMembersPK(clubId),
                    SK: clubMembersSK(authed.userId),
                    clubId,
                    userId: authed.userId,
                    role: invite.role ?? "member",
                    status: "active",
                    joinedAt: now,
                    GSI1PK: clubMembersGsiPK(authed.userId),
                    GSI1SK: clubMembersGsiSK(clubId)
                  },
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

        return json(200, { joined: true, acceptedInvite: true }, event);
      } catch (err: any) {
        if (err?.name === "TransactionCanceledException") {
          try {
            await ddb.send(
              new TransactWriteCommand({
                TransactItems: [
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
                  }
                ]
              })
            );
          } catch (err2: any) {
            if (err2?.name !== "TransactionCanceledException") throw err2;
          }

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
                Item: {
                  PK: clubMembersPK(clubId),
                  SK: clubMembersSK(authed.userId),
                  GSI1PK: clubMembersGsiPK(authed.userId),
                  GSI1SK: clubMembersGsiSK(clubId),
                  clubId,
                  userId: authed.userId,
                  role: "member",
                  status: "active",
                  joinedAt: now
                },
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

      return json(200, { joined: true }, event);
    } catch (err: any) {
      if (err?.name === "TransactionCanceledException") {
        return json(200, { joined: true, alreadyMember: true }, event);
      }
      throw err;
    }
  } catch (err: any) {
    console.error("joinClub error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to join club", event);
  }
};
