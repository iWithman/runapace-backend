// src/services/clubFeedCounters.ts
import { QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubFeedPK } from "@runapace/shared/db/keys";

export async function feedIncLikeCountBySK(input: {
  clubId: string;
  activitySK: string;
  inc: number;
}) {
  const { clubId, activitySK, inc } = input;
  if (!clubId || !activitySK || !Number.isFinite(inc) || inc === 0) return;

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.CLUB_FEED_TABLE!,
      Key: { PK: clubFeedPK(clubId), SK: activitySK },
      UpdateExpression: "SET #lc = if_not_exists(#lc, :z) + :inc",
      ExpressionAttributeNames: { "#lc": "likeCount" },
      ExpressionAttributeValues: { ":z": 0, ":inc": inc },
      ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
    })
  );
}

export async function feedIncCommentCountBySK(input: {
  clubId: string;
  activitySK: string;
  inc: number;
}) {
  const { clubId, activitySK, inc } = input;
  if (!clubId || !activitySK || !Number.isFinite(inc) || inc === 0) return;

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.CLUB_FEED_TABLE!,
      Key: { PK: clubFeedPK(clubId), SK: activitySK },
      UpdateExpression: "SET #cc = if_not_exists(#cc, :z) + :inc",
      ExpressionAttributeNames: { "#cc": "commentCount" },
      ExpressionAttributeValues: { ":z": 0, ":inc": inc },
      ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
    })
  );
}

export async function findFeedRowByActivityId(activityId: string) {
  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.CLUB_FEED_TABLE!,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": `ACTIVITY#${activityId}` },
      Limit: 1
    })
  );

  const item = res.Items?.[0] as any | undefined;
  if (!item?.PK || !item?.SK) return null;

  return { PK: String(item.PK), SK: String(item.SK), clubId: String(item.clubId ?? "") };
}