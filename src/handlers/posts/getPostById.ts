import { requireAuth } from "../../middleware/requireAuth";
import { json, notFound } from "../../middleware/http";
import { lookupPostById } from "../../services/postLookup";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const postId = event.pathParameters?.postId as string;
  const found = await lookupPostById(postId);
  if (!found) return notFound("Post not found", event);

  return json(200, found.item, event);
};
