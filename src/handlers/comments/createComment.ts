import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { userPK, commentPK, commentSK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { errorJson, json, notFound } from "../../middleware/http";
import { validateBody } from "../../middleware/validate";
import { lookupPostById } from "../../services/postLookup";
import { nanoid } from "nanoid";
import { nowISO } from "../../utils/now";
import { z } from "zod";

const schema = z.object({
  content: z.string().min(1).max(500),
});

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const postId = event.pathParameters?.postId as string;
  if (!postId) return errorJson(400, "BAD_REQUEST", "Missing postId", event);

  const body = await validateBody(event, schema);
  if ((body as any).statusCode) return body;

  const post = await lookupPostById(postId);
  if (!post) return notFound("Post not found", event);

  const userRes = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(authed.userId) }
    })
  );

  const user = userRes.Item;
  if (!user) return errorJson(500, "USER_MISSING", "User profile missing", event);

  const createdAt = nowISO();
  const commentId = nanoid();

  const commentItem = {
    PK: commentPK(postId),
    SK: commentSK(createdAt, commentId),
    commentId,
    postId,
    clubId: post.clubId,

    authorUserId: authed.userId,
    authorDisplayName: user.displayName ?? "Runner",
    authorAvatarKey: user.avatarKey ?? null,

    content: body.content,
    createdAt
  };

  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: process.env.COMMENTS_TABLE!,
              Item: commentItem
            }
          },
          {
            Update: {
              TableName: process.env.POSTS_TABLE!,
              Key: { PK: post.PK, SK: post.SK },
              UpdateExpression: "SET #cc = if_not_exists(#cc, :z) + :o",
              ExpressionAttributeNames: { "#cc": "commentCount" },
              ExpressionAttributeValues: { ":o": 1, ":z": 0 }
            }
          }
        ]
      })
    );

    return json(201, { commentId }, event);
  } catch (err) {
    console.error("createComment failed:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to create comment", event);
  }
};
