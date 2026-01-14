import { PutCommand, GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { forbidden, json, notFound, errorJson } from "../../middleware/http";
import { validateBody } from "../../middleware/validate";
import { createPostSchema } from "../../schemas/post.schema";
import { getUserRole, canPost } from "../../services/authzService";
import { nanoid } from "nanoid";
import { nowISO } from "../../utils/now";
import { clubPK, postPK, postSK, postLookupGsiPK, postLookupGsiSK, userPK } from "../../db/keys";
import { listClubMemberUserIds } from "../../services/listClubMemberUserIds";
import { notifyClubMembers } from "../../services/notificationService";
import { actorLabel } from "../../lib/actorLabel";
import { requireActiveUser } from "../../middleware/requireActiveUser";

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
      new GetCommand({ TableName: process.env.CLUBS_TABLE!, Key: { PK: clubPK(clubId) } })
    );
    const club = clubRes.Item as any;
    if (!club) return notFound("Club not found", event);

    const role = await getUserRole(clubId, authed.userId);
    const member = role !== "none";

    if (!canPost(role, member, !!club.allowMemberPosts)) {
      return forbidden("You do not have permission to post in this club", event);
    }

    const userRes = await ddb.send(
        new GetCommand({
          TableName: process.env.USERS_TABLE!,
          Key: { PK: userPK(authed.userId) }
        })
      );
    const user = userRes.Item as any;

    const createdAt = nowISO();
    const postId = nanoid();

    const item = {
      PK: postPK(clubId),
      SK: postSK(createdAt, postId),

      GSI1PK: postLookupGsiPK(postId),
      GSI1SK: postLookupGsiSK(clubId, createdAt),

      clubId,
      postId,
      authorUserId: authed.userId,
      authorDisplayName: user.displayName ?? "Runner",
      authorAvatarUrl: null,
      content: body.content,
      mediaUrls: body.mediaUrls ?? [],
      likeCount: 0,
      commentCount: 0,
      createdAt
    };

    await ddb.send(new PutCommand({ TableName: process.env.POSTS_TABLE!, Item: item }));

    try {
      const memberIds = await listClubMemberUserIds(clubId);

      const meRes = await ddb.send(
        new GetCommand({
          TableName: process.env.USERS_TABLE!,
          Key: { PK: userPK(authed.userId) },
        })
      );

      const me = meRes.Item as any | undefined;

      const actor = {
        displayName: me?.displayName ?? null,
        email: authed.email ?? null,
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

      console.log("NEW_POST notifications sent");
    } catch (e) {
      console.error("NEW_POST notifications failed:", e);
    }

    return json(201, { postId }, event);
  } catch (err) {
    console.error("createPost error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to create post", event);
  }
};
