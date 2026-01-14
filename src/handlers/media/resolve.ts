import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { requireAuth } from "../../middleware/requireAuth";
import { errorJson, json } from "../../middleware/http";
import { validateBody } from "../../middleware/validate";
import { resolveSchema } from "../../schemas/media.schema";
import { requireActiveUser } from "../../middleware/requireActiveUser";

const s3 = new S3Client({});

const READ_EXPIRES_SECONDS = 60 * 60 * 24 * 7;

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const body = await validateBody(event, resolveSchema);
  if ((body as any).statusCode) return body;

  const bucket = process.env.UPLOAD_BUCKET;
  if (!bucket) return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);

  const items = await Promise.all(
    body.keys.map(async (key) => {
      const url = await getSignedUrl(
        s3,
        new GetObjectCommand({ Bucket: bucket, Key: key }),
        { expiresIn: READ_EXPIRES_SECONDS }
      );
      return { key, url };
    })
  );

  return json(200, { items, expiresIn: READ_EXPIRES_SECONDS }, event);
};
