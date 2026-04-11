import { UpdateCommand } from "@aws-sdk/lib-dynamodb";

import { ddb } from "@runapace/shared/db/dynamo";
import { clubFeedPK } from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { validateBody } from "@runapace/shared/middleware/validate";
import { errorJson, forbidden, json, notFound } from "@runapace/shared/middleware/http";
import { lookupPostById } from "@runapace/shared/services/postLookup";
import { getUserRole } from "@runapace/shared/services/authzService";
import { nowISO } from "@runapace/shared/utils/now";
import { createPostSchema } from "@runapace/shared/schemas/post.schema";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const postId = event.pathParameters?.postId as string;
    if (!postId) return errorJson(400, "BAD_REQUEST", "Missing postId", event);

    const body = await validateBody(event, createPostSchema);
    if ((body as any).statusCode) return body;

    const post: any = await lookupPostById(postId);
    if (!post || post.status === "deleted") return notFound("Post not found", event);

    const clubId = String(post.clubId ?? "");
    if (!clubId) return errorJson(500, "INTERNAL_ERROR", "Post missing clubId", event);

    const role = await getUserRole(clubId, authed.userId);
    const isAuthor = String(post.userId ?? post.authorUserId) === String(authed.userId);
    const isAdminish = ["owner", "admin", "editor"].includes(String(role));
    if (!isAuthor && !isAdminish) return forbidden("You cannot edit this post", event);

    const updatedAt = nowISO();
    const nextContent = String(body.content).trim();

    const hasMediaKeys = Object.prototype.hasOwnProperty.call(body, "mediaKeys");
    const nextMediaKeys = hasMediaKeys
      ? Array.from(new Set((body.mediaKeys ?? []).filter(Boolean).map(String)))
      : null;

    const sets: string[] = [];
    const names: Record<string, string> = { "#content": "content" };
    const values: Record<string, any> = { ":c": nextContent, ":u": updatedAt };

    sets.push("#content = :c");
    sets.push("updatedAt = :u");

    if (hasMediaKeys) {
      names["#mediaKeys"] = "mediaKeys";
      values[":mk"] = nextMediaKeys;
      sets.push("#mediaKeys = :mk");
    }

    const updateExpr = `SET ${sets.join(", ")}${hasMediaKeys ? " REMOVE mediaUrls" : ""}`;

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.POSTS_TABLE!,
        Key: { PK: post.PK, SK: post.SK },
        UpdateExpression: updateExpr,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
      })
    );

    const feedSk = post.feedActivitySK || null; 
    if (feedSk) {
      const feedSets: string[] = [];
      const feedNames: Record<string, string> = { "#content": "content" };
      const feedValues: Record<string, any> = { ":c": nextContent.slice(0, 160), ":u": updatedAt };

      feedSets.push("#content = :c");
      feedSets.push("updatedAt = :u");

      if (hasMediaKeys) {
        feedNames["#mediaKeys"] = "mediaKeys";
        feedValues[":mk"] = nextMediaKeys;
        feedSets.push("#mediaKeys = :mk");
      }

      feedNames["#status"] = "status";
      feedValues[":active"] = "active";
      feedSets.push("#status = :active");

      await ddb.send(
        new UpdateCommand({
          TableName: process.env.CLUB_FEED_TABLE!,
          Key: { PK: clubFeedPK(clubId), SK: String(feedSk) },
          UpdateExpression: `SET ${feedSets.join(", ")}`,
          ExpressionAttributeNames: feedNames,
          ExpressionAttributeValues: feedValues,
          ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
        })
      );
    }

    return json(
      200,
      {
        ok: true,
        postId,
        updatedAt,
        content: nextContent,
        ...(hasMediaKeys ? { mediaKeys: nextMediaKeys } : {})
      },
      event
    );
  } catch (e) {
    console.error("updatePost failed:", e);
    return errorJson(500, "INTERNAL_ERROR", "Failed to update post", event);
  }
};