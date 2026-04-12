import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { nanoid } from "nanoid";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { errorJson, json } from "@runapace/shared/middleware/http";
import { validateBody } from "@runapace/shared/middleware/validate";
import { presignSchema } from "@runapace/shared/schemas/media.schema";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";

const s3 = new S3Client({});

const UPLOAD_EXPIRES_SECONDS = 60 * 5;

function normalizeExt(v: string) {
  const ext = String(v || "").trim().toLowerCase().replace(/^\./, "");
  if (ext === "jpeg") return "jpg";
  return ext;
}

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const body = await validateBody(event, presignSchema);
  if ((body as any).statusCode) return body;

  const bucket = process.env.UPLOAD_BUCKET;
  if (!bucket) {
    return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);
  }

  const fileExt = normalizeExt(body.fileExt);
  const contentType = String(body.contentType || "").trim().toLowerCase();

  const key = (() => {
    switch (body.type) {
      case "avatar":
        return `avatars/${authed.userId}/avatar.${fileExt || "jpg"}`;

      case "club-image":
        return `clubs/${body.clubId}/image.${fileExt || "jpg"}`;

      case "event-image":
        return `events/${body.clubId}/${body.eventId}/image.${fileExt || "jpg"}`;

      case "post-attachment":
        return `posts/${body.clubId}/attachments/${nanoid()}.${fileExt || "jpg"}`;
    }
  })();

  const cmd = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    ContentType: contentType
  });

  const uploadUrl = await getSignedUrl(s3, cmd, {
    expiresIn: UPLOAD_EXPIRES_SECONDS
  });

  return json(
    200,
    {
      uploadUrl,
      key
    },
    event
  );
};