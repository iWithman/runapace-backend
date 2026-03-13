import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { requireAuth } from "../../middleware/requireAuth";
import { errorJson, json } from "../../middleware/http";
import { validateBody } from "../../middleware/validate";
import { resolveSchema } from "../../schemas/media.schema";
import { requireActiveUser } from "../../middleware/requireActiveUser";

const s3 = new S3Client({});

const READ_EXPIRES_SECONDS = 60 * 60 * 24 * 7;

function normalizeKey(input: string) {
  let k = String(input || "").trim();
  if (!k) return "";

  k = k.replace(/^https?:\/\/[^/]+\//i, "");

  try {
    k = decodeURIComponent(k);
  } catch {}

  k = k.replace(/^\/+/, "");
  k = k.replace(/\/{2,}/g, "/");

  return k;
}

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const body = await validateBody(event, resolveSchema);
  if ((body as any).statusCode) return body;

  const bucket = process.env.UPLOAD_BUCKET;
  if (!bucket) {
    return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);
  }

  const keys = Array.from(
    new Set(
      (body.keys ?? [])
        .map((k: any) => normalizeKey(String(k)))
        .filter(Boolean)
    )
  );

  const items = await Promise.all(
    keys.map(async (key) => {
      try {
        const url = await getSignedUrl(
          s3,
          new GetObjectCommand({
            Bucket: bucket,
            Key: key
          }),
          { expiresIn: READ_EXPIRES_SECONDS }
        );

        return { key, url };
      } catch (e: any) {
        console.log("[auth media resolve] failed", {
          key,
          message: e?.message,
          name: e?.name
        });
        return null;
      }
    })
  );

  const finalItems = items.filter(Boolean);

  return json(200, { items: finalItems, expiresIn: READ_EXPIRES_SECONDS }, event);
};