import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { postLookupGsiPK } from "../db/keys";

export const lookupPostById = async (postId: string) => {
  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.POSTS_TABLE!,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :skPrefix)",
      ExpressionAttributeValues: {
        ":pk": postLookupGsiPK(postId),
        ":skPrefix": "CLUB#"
      },
      ScanIndexForward: false,
      Limit: 1
    })
  );

  const item = res.Items?.[0] ?? null;
  if (!item) return null;

  return {
    ...item,
    postId: item.postId ?? postId,
    clubId: item.clubId ?? null,
    authorUserId:
      item.authorUserId ??
      item.createdByUserId ??
      item.userId ??
      null
  };
};