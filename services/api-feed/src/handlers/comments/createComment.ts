import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { nanoid } from "nanoid";
import { z } from "zod";

import { ddb } from "@runapace/shared/db/dynamo";
import { commentPK, commentSK } from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { errorJson, json, notFound } from "@runapace/shared/middleware/http";
import { validateBody } from "@runapace/shared/middleware/validate";
import { lookupPostById } from "@runapace/shared/services/postLookup";
import { nowISO } from "@runapace/shared/utils/now";
import { buildNotification, createNotificationAndMaybePush } from "@runapace/shared/services/notificationService";
import { actorLabel } from "@runapace/shared/lib/actorLabel";
import { getActorForUser } from "@runapace/shared/lib/actor";

import { feedIncCommentCountBySK } from "../../services/clubFeedCounters";

const schema = z.object({
  content: z.string().min(1).max(500),
});

// Optional: TTL helper (keeps comment notifications from living forever)
function ttlDays(days: number) {
  const sec = Math.floor(Date.now() / 1000);
  return sec + days * 24 * 60 * 60;
}

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const postId = event.pathParameters?.postId as string;
  if (!postId) return errorJson(400, "BAD_REQUEST", "Missing postId", event);

  const body = await validateBody(event, schema);
  if ((body as any).statusCode) return body;

  const post = await lookupPostById(postId);
  if (!post || post?.status === "deleted") return notFound("Post not found", event);

  const actor = await getActorForUser(ddb, authed.userId, authed.email);
  const label = actorLabel(actor);

  if (!actor) return errorJson(500, "USER_MISSING", "User profile missing", event);

  const createdAt = nowISO();
  const commentId = nanoid();

  const commentItem = {
    PK: commentPK(postId),
    SK: commentSK(createdAt, commentId),
    commentId,
    postId,
    clubId: post.clubId,

    authorUserId: authed.userId,
    authorDisplayName: actor.displayName ?? "Runner",
    authorAvatarKey: actor.avatarKey ?? null,
    authorAvatarUrl: actor.avatarUrl ?? null,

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

    if (post.feedActivitySK) {
      await feedIncCommentCountBySK({
        clubId: post.clubId,
        activitySK: post.feedActivitySK,
        inc: +1
      });
    } else {
      console.warn("Missing post.feedActivitySK; skipping feed comment counter update", { postId });
    }

    try {
      const postAuthorId = post.authorUserId ?? null;

      if (postAuthorId && postAuthorId !== authed.userId) {
        const notif = buildNotification({
          userId: postAuthorId,
          actorUserId: authed.userId,
          actor,
          type: "COMMENT",
          title: "New comment",
          message: `${label} commented on your post`,
          clubId: post.clubId ?? null,
          entity: { kind: "post", id: postId },
          route: `/clubs/${post.clubId}/post/${post.postId}`,
          metadata: { postId, clubId: post.clubId ?? null, commentId },
          ttl: ttlDays(45)
        });

        await createNotificationAndMaybePush({
          ...notif,
          push: { ...(notif.push ?? {}), shouldSend: true }
        });
      }

    } catch (nerr) {
      console.error("COMMENT notification failed:", nerr);
    }

    return json(201, { commentId }, event);
  } catch (err) {
    console.error("createComment failed:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to create comment", event);
  }
};
