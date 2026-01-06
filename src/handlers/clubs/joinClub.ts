import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { clubPK, clubMembersPK, clubMembersSK, clubMembersGsiPK, clubMembersGsiSK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { errorJson, json, notFound } from "../../middleware/http";
import { nowISO } from "../../utils/now";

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

    const now = nowISO();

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
  } catch (err) {
    console.error("joinClub error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to join club", event);
  }
};
