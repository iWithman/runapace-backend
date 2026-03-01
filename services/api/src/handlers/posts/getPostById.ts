import { requireAuth } from "../../middleware/requireAuth";
import { json, notFound, errorJson } from "../../middleware/http";
import { lookupPostById } from "../../services/postLookup";
import { requireActiveUser } from "../../middleware/requireActiveUser";
import { hasUserLikedPost } from "../../services/postLikes";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const postId = event.pathParameters?.postId as string;
    if (!postId) return errorJson(400, "BAD_REQUEST", "Missing postId", event);

    const post = await lookupPostById(postId);
    if (!post) return notFound("Post not found", event);

    console.log("GET_POST likedByMe check", {
      postId,
      authedUserId: authed.userId,
    });


    const likedByMe = await hasUserLikedPost(postId, authed.userId);

    return json(200, { ok: true, post: { ...post, likedByMe } }, event);
  } catch (e) {
    console.error("getPostById failed:", e);
    return errorJson(500, "INTERNAL_ERROR", "Failed to get post", event);
  }
};

