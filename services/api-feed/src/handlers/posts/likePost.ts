import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";

import { ddb } from "@runapace/shared/db/dynamo";
import { userPK, postLikesPK, postLikesSK } from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { errorJson, json, notFound } from "@runapace/shared/middleware/http";
import { lookupPostById } from "@runapace/shared/services/postLookup";
import { nowISO } from "@runapace/shared/utils/now";
import { buildNotification, createNotification } from "@runapace/shared/services/notificationService";
import { actorLabel } from "@runapace/shared/lib/actorLabel";

import { feedIncLikeCountBySK } from "../../services/clubFeedCounters";

function ttlDays(days: number) {
  const sec = Math.floor(Date.now() / 1000);
  return sec + days * 24 * 60 * 60;
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const postId = event.pathParameters?.postId as string;
    if (!postId) return errorJson(400, "BAD_REQUEST", "Missing postId", event);

    const post = await lookupPostById(postId);
    if (!post) return notFound("Post not found", event);

    const createdAt = nowISO();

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
                  clubId: post.clubId,
                  userId: authed.userId,
                  createdAt,
                },
                ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)",
              },
            },
            {
              Update: {
                TableName: process.env.POSTS_TABLE!,
                Key: { PK: post.PK, SK: post.SK },
                UpdateExpression: "SET likeCount = if_not_exists(likeCount, :z) + :inc",
                ExpressionAttributeValues: {
                  ":z": 0,
                  ":inc": 1,
                },
                ConditionExpression: "attribute_exists(PK)",
              },
            },
          ],
        })
      );

      if (post.feedActivitySK) {
        await feedIncLikeCountBySK({
          clubId: post.clubId,
          activitySK: post.feedActivitySK,
          inc: +1
        });
      } else {
        console.warn(
          "Missing post.feedActivitySK; skipping feed counter update",
          {
            postId,
            clubId: post.clubId
          }
        );
      }

    } catch (err: any) {
      if (err?.name === "TransactionCanceledException") {
        return json(200, { liked: true, alreadyLiked: true }, event);
      }
      throw err;
    }

    try {
      const postAuthorId =
        (post as any).authorUserId ?? (post as any).createdByUserId ?? null;

      if (postAuthorId && postAuthorId !== authed.userId) {
        const userRes = await ddb.send(
          new GetCommand({
            TableName: process.env.USERS_TABLE!,
            Key: { PK: userPK(authed.userId) },
          })
        );

        const me = userRes.Item as any | undefined;

        const actor = {
          displayName: me?.displayName ?? null,
          email: (authed as any).email ?? null,
        };

        const label = actorLabel(actor);

        const notif = buildNotification({
          userId: postAuthorId,
          actorUserId: authed.userId,
          actor, 
          type: "LIKE", 
          title: "New like",
          message: `${label} liked your post`,
          clubId: post.clubId ?? null,
          entity: { kind: "post", id: postId },
          route: `/clubs/${post.clubId}/post/${post.postId}`,
          metadata: { postId, clubId: post.clubId ?? null, action: "like" },

          ttl: ttlDays(14)
        });

        await createNotification(notif);
      }
    } catch (nerr) {
      console.error("LIKE notification failed:", nerr);
    }

    return json(200, { liked: true }, event);
  } catch (err) {
    console.error("likePost error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to like post", event);
  }
};
