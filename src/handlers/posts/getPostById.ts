import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { json, notFound, errorJson } from "../../middleware/http";
import { postPK, postSK } from "../../db/keys"; // adjust to your actual keys
import { lookupPostById } from "../../services/postLookup";
import { requireActiveUser } from "../../middleware/requireActiveUser";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const postId = event.pathParameters?.postId as string;
  if (!postId) return errorJson(400, "BAD_REQUEST", "Missing postId", event);

  const post = await lookupPostById(postId);
  if (!post) return notFound("Post not found", event);

  return json(200, { ok: true, post }, event);
};
