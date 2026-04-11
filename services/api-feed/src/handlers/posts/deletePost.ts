import { UpdateCommand } from "@aws-sdk/lib-dynamodb";

import { ddb } from "@runapace/shared/db/dynamo";
import { clubFeedPK } from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { errorJson, forbidden, json, notFound } from "@runapace/shared/middleware/http";
import { lookupPostById } from "@runapace/shared/services/postLookup";
import { getUserRole } from "@runapace/shared/services/authzService";
import { nowISO } from "@runapace/shared/utils/now";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const postId = event.pathParameters?.postId as string;
    if (!postId) return errorJson(400, "BAD_REQUEST", "Missing postId", event);

    const post: any = await lookupPostById(postId);
    if (!post || post.status === "deleted") return notFound("Post not found", event);

    const clubId = String(post.clubId ?? "");
    const role = await getUserRole(clubId, authed.userId);

    const isAuthor = String(post.userId ?? post.authorUserId) === String(authed.userId);
    const isAdminish = ["owner", "admin", "editor"].includes(String(role));
    if (!isAuthor && !isAdminish) return forbidden("You cannot delete this post", event);

    const deletedAt = nowISO();

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.POSTS_TABLE!,
        Key: { PK: post.PK, SK: post.SK },
        UpdateExpression: "SET #status = :d, deletedAt = :t, updatedAt = :t",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":d": "deleted", ":t": deletedAt },
        ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
      })
    );

    const feedSk = post.feedActivitySK || null;
    if (feedSk) {
      await ddb.send(
        new UpdateCommand({
          TableName: process.env.CLUB_FEED_TABLE!,
          Key: { PK: clubFeedPK(clubId), SK: String(feedSk) },
          UpdateExpression: "SET #status = :d, deletedAt = :t, updatedAt = :t",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: { ":d": "deleted", ":t": deletedAt },
          ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
        })
      );
    }

    return json(200, { ok: true, postId, deletedAt }, event);
  } catch (e) {
    console.error("deletePost failed:", e);
    return errorJson(500, "INTERNAL_ERROR", "Failed to delete post", event);
  }
};