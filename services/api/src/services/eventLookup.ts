import { QueryCommand } from "@aws-sdk/lib-dynamodb"
import { ddb } from "../db/dynamo"
import { eventPK } from "../db/keys"

export const lookupEventById = async (clubId: string, eventId: string) => {
  const byId = await ddb.send(
    new QueryCommand({
      TableName: process.env.EVENTS_TABLE!,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk AND GSI1SK = :sk",
      ExpressionAttributeValues: {
        ":pk": `EVENT#${eventId}`,
        ":sk": `CLUB#${clubId}`
      },
      Limit: 1
    })
  )

  const hit = (byId.Items || [])[0]
  if (hit) return hit

  const fallback = await ddb.send(
    new QueryCommand({
      TableName: process.env.EVENTS_TABLE!,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": eventPK(clubId) }
    })
  )

  const item = (fallback.Items || []).find((it: any) =>
    String(it?.eventId || "") === eventId || String(it?.SK || "").endsWith(`#${eventId}`)
  )

  return item || null
}
