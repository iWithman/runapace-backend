import { QueryCommand } from "@aws-sdk/lib-dynamodb";

import { ddb } from "@runapace/shared/db/dynamo";
import { commentPK } from "@runapace/shared/db/keys";
import { decodeCursor, encodeCursor } from "@runapace/shared/utils/cursor";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { json, errorJson } from "@runapace/shared/middleware/http";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const postId = event.pathParameters?.postId as string;
  if (!postId) return errorJson(400, "BAD_REQUEST", "Missing postId", event);

  const limit = Math.min(Number(event.queryStringParameters?.limit || 50), 100);
  const cursor = decodeCursor(event.queryStringParameters?.cursor);

  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.COMMENTS_TABLE!,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": commentPK(postId) },
      Limit: limit,
      ExclusiveStartKey: cursor,
      ScanIndexForward: false
    })
  );

  const items = (res.Items || []).map((c: any) => ({
    commentId: c.commentId,
    postId: c.postId,
    clubId: c.clubId,
    content: c.content,
    createdAt: c.createdAt,

    author: {
      userId: c.authorUserId,
      displayName: c.authorDisplayName,
      avatarKey: c.authorAvatarKey,
      avatarUrl: c.authorAvatarUrl
    }
  }));

  return json(200, { items, nextCursor: encodeCursor(res.LastEvaluatedKey) }, event);
};
