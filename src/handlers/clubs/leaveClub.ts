import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb"
import { ddb } from "../../db/dynamo"
import { clubPK, clubMembersPK, clubMembersSK } from "../../db/keys"
import { requireAuth } from "../../middleware/requireAuth"
import { json, errorJson, notFound } from "../../middleware/http"
import { requireActiveUser } from "../../middleware/requireActiveUser"

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;


    const clubId = event.pathParameters?.clubId as string
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event)

    const clubRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) }
      })
    )
    if (!clubRes.Item) return notFound("Club not found", event)

    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Delete: {
                TableName: process.env.CLUB_MEMBERS_TABLE!,
                Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(authed.userId) },
                ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
              }
            },
            {
              Update: {
                TableName: process.env.CLUBS_TABLE!,
                Key: { PK: clubPK(clubId) },
                UpdateExpression: "SET memberCount = if_not_exists(memberCount, :one) + :negOne",
                ExpressionAttributeValues: { ":negOne": -1, ":zero": 0, ":one": 1 },
                ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(memberCount) OR memberCount > :zero)"
              }
            }
          ]
        })
      )

      return json(200, { left: true }, event)
    } catch (err: any) {
      if (err?.name === "TransactionCanceledException") {
        return json(200, { left: true, alreadyLeft: true }, event)
      }
      throw err
    }
  } catch (err) {
    console.error("leaveClub error:", err)
    return errorJson(500, "INTERNAL_ERROR", "Failed to leave club", event)
  }
}
