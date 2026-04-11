import { PutCommand, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { nanoid } from "nanoid";

import { ddb } from "@runapace/shared/db/dynamo";
import {
  clubPK,
  postPK,
  postSK,
  postLookupGsiPK,
  postLookupGsiSK,
  userPK
} from "@runapace/shared/db/keys";

import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { forbidden, json, notFound, errorJson, planLimit } from "@runapace/shared/middleware/http";
import { validateBody } from "@runapace/shared/middleware/validate";

import { createPostSchema } from "@runapace/shared/schemas/post.schema";
import { getUserRole, canPost } from "@runapace/shared/services/authzService";

import { nowISO } from "@runapace/shared/utils/now";
import { monthStartIsoUTC, nextMonthStartIsoUTC } from "@runapace/shared/utils/months";

import { listClubMemberUserIds } from "@runapace/shared/services/listClubMemberUserIds";
import { notifyClubMembers } from "@runapace/shared/services/notificationService";
import { actorLabel } from "@runapace/shared/lib/actorLabel";

import { putClubActivity } from "../../services/clubFeedService";

async function countPostsSince(clubId: string, sinceIso: string) {
  const pk = postPK(clubId);
  const skMin = `POST#${sinceIso}`;

  let count = 0;
  let lastKey: any = undefined;

  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.POSTS_TABLE!,
        KeyConditionExpression: "PK = :pk AND SK >= :skMin",
        ExpressionAttributeValues: {
          ":pk": pk,
          ":skMin": skMin
        },
        ExclusiveStartKey: lastKey,
        Select: "COUNT"
      })
    );

    count += res.Count ?? 0;
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);

  return count;
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const body = await validateBody(event, createPostSchema);
    if ((body as any).statusCode) return body;

    const clubRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) }
      })
    );
    const club = clubRes.Item as any | undefined;
    if (!club) return notFound("Club not found", event);

    const ownerId = String(club.ownerUserId ?? "");
    if (!ownerId) return errorJson(500, "INTERNAL_ERROR", "Club missing ownerUserId", event);

    const ownerRes = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(ownerId) },
        ProjectionExpression: "#ownerPlan",
        ExpressionAttributeNames: { "#ownerPlan": "ownerPlan" }
      })
    );
    const ownerPlan = ((ownerRes.Item as any)?.ownerPlan ?? "free") as "free" | "pro";

    const role = await getUserRole(clubId, authed.userId);
    const member = role !== "none";
    const isOwner = ownerId === authed.userId;

    if (ownerPlan === "free") {
      if (!isOwner) {
        return forbidden("Only the club owner can post on the Free plan", event);
      }

      const POSTS_FREE_LIMIT = 4;

      const now = nowISO();
      const periodStart = monthStartIsoUTC(now);
      const periodEnd = nextMonthStartIsoUTC(now);

      const used = await countPostsSince(clubId, periodStart);
      if (used >= POSTS_FREE_LIMIT) {
        return planLimit(
          "Free plan allows 4 posts per month. Upgrade to Pro for unlimited posts.",
          {
            feature: "posts",
            plan: "free",
            limit: POSTS_FREE_LIMIT,
            used,
            period: "month",
            resetsAt: periodEnd
          },
          event
        );
      }
    } else {
      if (!canPost(role, member, !!club.allowMemberPosts)) {
        return forbidden("You do not have permission to post in this club", event);
      }
    }

    const userRes = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) }
      })
    );
    const user = userRes.Item as any | undefined;

    const createdAt = nowISO();
    const postId = nanoid();

    const content = String((body as any).content ?? "").trim();

    const item = {
      PK: postPK(clubId),
      SK: postSK(createdAt, postId),

      GSI1PK: postLookupGsiPK(postId),
      GSI1SK: postLookupGsiSK(clubId, createdAt),

      clubId,
      postId,

      userId: authed.userId,
      displayName: user?.displayName ?? "Runner",
      avatarKey: user?.avatarKey ?? null,
      avatarUrl: user?.avatarUrl ?? null,

      status: "active",
      deletedAt: null,
      updatedAt: null,
      content,
      mediaKeys: Array.isArray((body as any).mediaKeys) ? (body as any).mediaKeys : [],  

      likeCount: 0,
      commentCount: 0,

      createdAt
    };

    await ddb.send(
      new PutCommand({
        TableName: process.env.POSTS_TABLE!,
        Item: item,
        ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
      })
    );

    try {
      const feedRes = await putClubActivity({
        clubId,
        clubName: club?.name ?? null,
        clubImageKey: club?.imageKey ?? null,
        clubImageUrl: club?.imageUrl ?? null,
        type: "POST_CREATED",
        createdAtISO: createdAt,
        actorUserId: authed.userId,
        actorDisplayName: user?.displayName ?? "Runner",
        actorAvatarKey: user?.avatarKey ?? null,
        actorAvatarUrl: user?.avatarUrl ?? null,
        postId,
        content: content.slice(0, 160),
        mediaKeys: Array.isArray((body as any).mediaKeys) ? (body as any).mediaKeys : [],
        likeCount: 0,
        commentCount: 0,
        route: `/clubs/${clubId}/post/${postId}`,
        metadata: { action: "post_created" }
      });

      await ddb.send(
        new UpdateCommand({
          TableName: process.env.POSTS_TABLE!,
          Key: { PK: postPK(clubId), SK: postSK(createdAt, postId) },
          UpdateExpression: "SET feedActivityId = :aid, feedActivitySK = :ask",
          ExpressionAttributeValues: {
            ":aid": feedRes.activityId,
            ":ask": feedRes.activitySK
          }
        })
      );
    } catch (e) {
      console.error("club feed write failed (post):", e);
    }

    try {
      const memberIds = await listClubMemberUserIds(clubId);

      const actor = {
        displayName: user?.displayName ?? null,
        email: authed.email ?? null
      };
      const label = actorLabel(actor);

      await notifyClubMembers({
        clubId,
        recipients: memberIds,
        actorUserId: authed.userId,
        actor,
        type: "NEW_POST",
        title: "New post",
        message: `${label} posted in the club`,
        route: `/clubs/${clubId}`,
        entity: { kind: "post", id: postId },
        metadata: { clubId, postId }
      });
    } catch (e) {
      console.error("NEW_POST notifications failed:", e);
    }

    return json(201, { postId }, event);
  } catch (err) {
    console.error("createPost error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to create post", event);
  }
};