import { TransactWriteCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { json, errorJson, notFound } from "../../middleware/http";
import { postLikesPK, postLikesSK, postLookupGsiPK } from "../../db/keys";
import { nowISO } from "../../utils/now";

async function findPostById(postId: string) {
  const q = await ddb.send(
    new QueryCommand({
      TableName: process.env.POSTS_TABLE!,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": postLookupGsiPK(postId) },
      Limit: 1
    })
  );
  return (q.Items?.[0] as any) || null;
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const postId = event?.pathParameters?.postId as string;
    if (!postId) return errorJson(400, "BAD_REQUEST", "Missing postId", event);

    const post = await findPostById(postId);
    if (!post) return notFound("Post not found", event);

    const now = nowISO();

    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: process.env.POST_LIKES_TABLE!,
                Item: {
                  PK: postLikesPK(postId),
                  SK: postLikesSK(authed.userId),
                  postId,
                  userId: authed.userId,
                  createdAt: now
                },
                ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
              }
            },
            {
              Update: {
                TableName: process.env.POSTS_TABLE!,
                Key: { PK: post.PK, SK: post.SK },
                UpdateExpression: "SET likeCount = if_not_exists(likeCount, :z) + :inc",
                ExpressionAttributeValues: { ":z": 0, ":inc": 1 },
              }
            }
          ]
        })
      );
      return json(200, { liked: true }, event);
    } catch (err: any) {
      if (err?.name === "TransactionCanceledException") {
        return json(200, { liked: true, alreadyLiked: true }, event);
      }
      throw err;
    }
  } catch (err) {
    console.error("likePost error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to like post", event);
  }
};
