import { requireAuth } from "../../middleware/requireAuth";
import { json, notFound } from "../../middleware/http";
import { lookupPostById } from "../../services/postLookup";
import { requireActiveUser } from "../../middleware/requireActiveUser";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const postId = event.pathParameters?.postId as string;
  const found = await lookupPostById(postId);
  if (!found) return notFound("Post not found", event);

  return json(200, found.item, event);
};
