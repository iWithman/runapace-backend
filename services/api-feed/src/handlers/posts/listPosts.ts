import { QueryCommand, BatchGetCommand } from "@aws-sdk/lib-dynamodb";

import { ddb } from "@runapace/shared/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { json, errorJson } from "@runapace/shared/middleware/http";
import { postPK, postLikesPK, postLikesSK } from "@runapace/shared/db/keys";
import { decodeCursor, encodeCursor, parseLimit } from "@runapace/shared/utils/cursor";
import { chunk } from "@runapace/shared/utils/batch";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event?.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const limit = parseLimit(event?.queryStringParameters?.limit, 20, 50);
    const cursor = decodeCursor(event?.queryStringParameters?.cursor);

    const q = await ddb.send(
      new QueryCommand({
        TableName: process.env.POSTS_TABLE!,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: { ":pk": postPK(clubId) },
        Limit: limit,
        ExclusiveStartKey: cursor,
        ScanIndexForward: false
      })
    );

    const posts = ((q.Items ?? []) as any[]).filter((p) => p?.status !== "deleted");
    const postIds = posts.map((p) => p.postId).filter(Boolean);

    const likedSet = new Set<string>();

    for (const group of chunk(postIds, 100)) {
      const res = await ddb.send(
        new BatchGetCommand({
          RequestItems: {
            [process.env.POST_LIKES_TABLE!]: {
              Keys: group.map((postId) => ({
                PK: postLikesPK(postId),
                SK: postLikesSK(authed.userId)
              }))
            }
          }
        })
      );

      const likes = (res.Responses?.[process.env.POST_LIKES_TABLE!] ?? []) as any[];
      for (const l of likes) {
        const pid = l.postId || l.PK?.replace("POST#", "");
        if (pid) likedSet.add(pid);
      }
    }

    const items = posts.map((p) => ({
      postId: p.postId,
      clubId: p.clubId,
      content: p.content,
      mediaKeys: p.mediaKeys ?? [],
      createdAt: p.createdAt,
      author: {
        userId: p.userId,
        displayName: p.displayName ?? null,
        avatarKey: p.avatarKey ?? null,
        avatarUrl: p.avatarUrl ?? null
      },
      likeCount: p.likeCount ?? 0,
      commentCount: p.commentCount ?? 0,
      likedByMe: likedSet.has(p.postId)
    }));

    return json(
      200,
      {
        items,
        nextCursor: encodeCursor(q.LastEvaluatedKey)
      },
      event
    );
  } catch (err) {
    console.error("listPosts error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to list posts", event);
  }
};
