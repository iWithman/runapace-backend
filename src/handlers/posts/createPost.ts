import { PutCommand, GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { forbidden, json, notFound } from "../../middleware/http";
import { validateBody } from "../../middleware/validate";
import { createPostSchema } from "../../schemas/post.schema";
import { getUserRole, canPost } from "../../services/authzService";
import { nanoid } from "nanoid";
import { nowISO } from "../../utils/now";
import { clubPK, postPK, postSK, postLookupGsiPK, postLookupGsiSK } from "../../db/keys";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const clubId = event.pathParameters?.clubId as string;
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
    authorDisplayName: "TODO",
    authorAvatarUrl: null,
    content: body.content,
    mediaUrls: body.mediaUrls ?? [],
    likeCount: 0,
    commentCount: 0,
    createdAt
  };

  await ddb.send(new PutCommand({ TableName: process.env.POSTS_TABLE!, Item: item }));

  return json(201, { postId }, event);
};
