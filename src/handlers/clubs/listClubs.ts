import { QueryCommand, ScanCommand } from "@aws-sdk/lib-dynamodb"
import { ddb } from "../../db/dynamo"
import { decodeCursor, encodeCursor } from "../../db/pagination"
import { json } from "../../middleware/http"

const toClubDto = (item: any) => ({
  clubId: item.clubId,
  ownerUserId: item.ownerUserId,
  name: item.name,
  homeCity: item.homeCity ?? item.city ?? null,
  about: item.about ?? "",
  imageKey: item.imageKey ?? null,
  imageUrl: item.imageUrl ?? null,
  memberCount: item.memberCount ?? 0,
  allowMemberPosts: !!item.allowMemberPosts,
  visibility: item.visibility ?? "public",
  meetupLocation: item.meetupLocation ?? null,
  schedule: item.schedule ?? null,
  experienceLevel: item.experienceLevel ?? [],
  noDrop: !!item.noDrop,
  postRunSocial: item.postRunSocial ?? null,
  allowed: item.allowed ?? null,
  lat: typeof item.lat === "number" ? item.lat : null,
  lng: typeof item.lng === "number" ? item.lng : null,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt
})

export const handler = async (event: any) => {
  const limit = Math.min(Number(event.queryStringParameters?.limit || 20), 50)
  const cursor = decodeCursor(event.queryStringParameters?.cursor)

  const homeCity = event.queryStringParameters?.homeCity?.trim()
  const legacyCity = event.queryStringParameters?.city?.trim()
  const city = homeCity || legacyCity

  if (city) {
    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUBS_TABLE!,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": `CITY#${city}` },
        Limit: limit,
        ExclusiveStartKey: cursor
      })
    )

    const items = (res.Items || []).map(toClubDto)
    return json(200, { items, nextCursor: encodeCursor(res.LastEvaluatedKey) }, event)
  }

  const res = await ddb.send(
    new ScanCommand({
      TableName: process.env.CLUBS_TABLE!,
      Limit: limit,
      ExclusiveStartKey: cursor
    })
  )

  const items = (res.Items || []).map(toClubDto)
  return json(200, { items, nextCursor: encodeCursor(res.LastEvaluatedKey) }, event)
}
