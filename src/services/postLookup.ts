import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { postLookupGsiPK } from "../db/keys";

export const lookupPostById = async (postId: string) => {
  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.POSTS_TABLE!,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: {
        ":pk": postLookupGsiPK(postId)
      },
      Limit: 1
    })
  );

  return res.Items?.[0] || null; 
};
