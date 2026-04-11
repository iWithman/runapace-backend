import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";

import { ddb } from "@runapace/shared/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { errorJson, json, notFound } from "@runapace/shared/middleware/http";
import { postLikesPK, postLikesSK } from "@runapace/shared/db/keys";
import { lookupPostById } from "@runapace/shared/services/postLookup";

import { feedIncLikeCountBySK } from "../../services/clubFeedCounters";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const postId = event.pathParameters?.postId as string;
  if (!postId) return errorJson(400, "BAD_REQUEST", "Missing postId", event);

  const post = await lookupPostById(postId);
  if (!post) return notFound("Post not found", event);

  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Delete: {
              TableName: process.env.POST_LIKES_TABLE!,
              Key: {
                PK: postLikesPK(postId),
                SK: postLikesSK(authed.userId),
              },
              ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
            }
          },
          {
            Update: {
              TableName: process.env.POSTS_TABLE!,
              Key: { PK: post.PK, SK: post.SK },
              ExpressionAttributeNames: { "#lc": "likeCount" },
              ExpressionAttributeValues: {
                ":one": 1,
                ":zero": 0
              },
              ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(#lc) OR #lc > :zero)",
              UpdateExpression: "SET #lc = if_not_exists(#lc, :zero) - :one"
            }
          }
        ]
      })
    );

    if (post.feedActivitySK) {
      await feedIncLikeCountBySK({
        clubId: post.clubId,
        activitySK: post.feedActivitySK,
        inc: -1
      });
    } else {
      console.warn("Missing post.feedActivitySK; skipping feed counter update", {
        postId,
        clubId: post.clubId
      });
    }

    return json(200, { liked: false }, event);
  } catch (err: any) {
    if (err?.name === "TransactionCanceledException") {
      return json(200, { liked: false, alreadyUnliked: true }, event);
    }

    console.error("unlikePost failed:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to unlike post", event);
  }
};
