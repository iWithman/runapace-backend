import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { json, notFound, errorJson } from "@runapace/shared/middleware/http";
import { lookupPostById } from "@runapace/shared/services/postLookup";
import { hasUserLikedPost } from "@runapace/shared/services/postLikes";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const postId = event.pathParameters?.postId as string;
    if (!postId) return errorJson(400, "BAD_REQUEST", "Missing postId", event);

    const currentPost = await lookupPostById(postId);
    if (!currentPost || currentPost?.status === "deleted") return notFound("Post not found", event);

    const likedByMe = await hasUserLikedPost(postId, authed.userId);

    const post = { 
      ...currentPost, 
      likedByMe,
      author: {
        userId: currentPost.authorUserId ?? currentPost.userId ?? null,
        displayName: currentPost.displayName ?? currentPost.authorDisplayName ?? null,
        avatarKey: currentPost.avatarKey ?? currentPost.authorAvatarKey ?? null,
        avatarUrl: currentPost.avatarUrl ?? currentPost.authorAvatarUrl ?? null,
      }
    } 

    return json(200, { ok: true, post }, event);
  } catch (e) {
    console.error("getPostById failed:", e);
    return errorJson(500, "INTERNAL_ERROR", "Failed to get post", event);
  }
};

