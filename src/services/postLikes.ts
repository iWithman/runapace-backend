// services/postLikes.ts
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { postLikesPK, postLikesSK } from "../db/keys";

export async function hasUserLikedPost(postId: string, userId: string) {


  const res = await ddb.send(
    new GetCommand({
      TableName: process.env.POST_LIKES_TABLE!,
      Key: { PK: postLikesPK(postId), SK: postLikesSK(userId) },
      ProjectionExpression: "PK"
    })
  );

  return !!res.Item;
}
