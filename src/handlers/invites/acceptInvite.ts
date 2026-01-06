import { QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import {
  inviteEmailGsiPK,
  clubMembersPK,
  clubMembersSK,
  clubMembersGsiPK,
  clubMembersGsiSK,
  clubPK
} from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { badRequest, conflict, json, notFound, errorJson } from "../../middleware/http";
import { nowISO } from "../../utils/now";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const inviteId = event.pathParameters?.inviteId as string;
    if (!inviteId) return badRequest("Missing inviteId", event);

    const emailLower = authed.email?.toLowerCase();
    if (!emailLower) return badRequest("Missing email claim on token", event);

    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUB_INVITES_TABLE!,
        IndexName: "GSI1_ALL",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": inviteEmailGsiPK(emailLower) }
      })
    );

    const invite = (res.Items || []).find((i: any) => i.inviteId === inviteId) as any;
    if (!invite) return notFound("Invite not found", event);
    if (invite.status !== "pending") return conflict("Invite is not pending", event);

    const clubId = invite.clubId;
    const joinedAt = nowISO();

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
                  role: invite.role,
                  status: "active",
                  joinedAt,
                  GSI1PK: clubMembersGsiPK(authed.userId),
                  GSI1SK: clubMembersGsiSK(clubId)
                },
                ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
              }
            },
            {
              Update: {
                TableName: process.env.CLUB_INVITES_TABLE!,
                Key: { PK: invite.PK, SK: invite.SK },
                UpdateExpression: "SET #status = :accepted, acceptedAt = :t",
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: {
                  ":accepted": "accepted",
                  ":pending": "pending",
                  ":t": joinedAt
                },
                ConditionExpression: "#status = :pending"
              }
            },
            {
              Update: {
                TableName: process.env.CLUBS_TABLE!,
                Key: { PK: clubPK(clubId) },
                UpdateExpression: "SET memberCount = if_not_exists(memberCount, :zero) + :one",
                ExpressionAttributeValues: { ":one": 1, ":zero": 0 }
              }
            }
          ]
        })
      );

      return json(200, { ok: true, clubId }, event);
    } catch (err: any) {
      if (err?.name !== "TransactionCanceledException") throw err;

      try {
        await ddb.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Update: {
                  TableName: process.env.CLUB_INVITES_TABLE!,
                  Key: { PK: invite.PK, SK: invite.SK },
                  UpdateExpression: "SET #status = :accepted, acceptedAt = :t",
                  ExpressionAttributeNames: { "#status": "status" },
                  ExpressionAttributeValues: {
                    ":accepted": "accepted",
                    ":pending": "pending",
                    ":t": joinedAt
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

      return json(200, { ok: true, clubId, alreadyMember: true }, event);
    }
  } catch (err) {
    console.error("acceptInvite error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to accept invite", event);
  }
};
