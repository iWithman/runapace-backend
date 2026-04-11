import { QueryCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { decodeCursor, encodeCursor } from "../../../../src/utils/cursor";
import { json } from "../../../../src/middleware/http";
import { signPublicMediaUrl } from "../../../../src/services/publicMediaService";


const toClubDto = async (item: any, bucket: string) => ({
  clubId: item.clubId,
  ownerUserId: item.ownerUserId,
  name: item.name,
  homeCity: item.homeCity ?? item.city ?? null,
  about: item.about ?? "",
  imageKey: item.imageKey ?? null,
  imageUrl: await signPublicMediaUrl(bucket, item.imageKey),
  memberCount: item.memberCount ?? 0,
  allowMemberPosts: !!item.allowMemberPosts,
  visibility: item.visibility ?? "public",
  status: item.status ?? "active",
  deleteStatus: item.deleteStatus ?? null,
  purgeAt: item.purgeAt ?? null,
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
});

export const handler = async (event: any) => {
  const limit = Math.min(Number(event.queryStringParameters?.limit || 50), 100);
  const cursor = decodeCursor(event.queryStringParameters?.cursor);

  const homeCity = event.queryStringParameters?.homeCity?.trim();
  const legacyCity = event.queryStringParameters?.city?.trim();
  const city = homeCity || legacyCity;

  const filterExpression = `
    (attribute_not_exists(#status) OR #status = :active)
    AND (attribute_not_exists(#deleteStatus) OR #deleteStatus <> :pending)
    AND (attribute_not_exists(#visibility) OR #visibility = :public)
  `.trim();

  const exprNames = {
    "#status": "status",
    "#deleteStatus": "deleteStatus",
    "#visibility": "visibility"
  };

  const exprValues = {
    ":active": "active",
    ":pending": "pending_delete",
    ":public": "public"
  };

  const bucket = process.env.UPLOAD_BUCKET!;
  if (city) {
    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUBS_TABLE!,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeNames: exprNames,
        ExpressionAttributeValues: {
          ":pk": `CITY#${city}`,
          ...exprValues
        },
        FilterExpression: filterExpression,
        Limit: limit,
        ExclusiveStartKey: cursor
      })
    );

    return json(
      200,
      {
        items: await Promise.all((res.Items || []).map((item) => toClubDto(item, bucket))),
        nextCursor: encodeCursor(res.LastEvaluatedKey)
      },
      event
    );
  }

  const res = await ddb.send(
    new ScanCommand({
      TableName: process.env.CLUBS_TABLE!,
      ExpressionAttributeNames: exprNames,
      ExpressionAttributeValues: exprValues,
      FilterExpression: filterExpression,
      Limit: limit,
      ExclusiveStartKey: cursor
    })
  );


  return json(
    200,
    {
      items: await Promise.all((res.Items || []).map((item) => toClubDto(item, bucket))),
      nextCursor: encodeCursor(res.LastEvaluatedKey)
    },
    event
  );
};