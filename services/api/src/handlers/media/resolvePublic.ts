import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { errorJson, json } from "@runapace/shared/middleware/http";
import { validateBody } from "@runapace/shared/middleware/validate";
import { resolveSchema } from "@runapace/shared/schemas/media.schema";

const s3 = new S3Client({});

const READ_EXPIRES_SECONDS = 60 * 60 * 24 * 7;
const PUBLIC_KEY_PREFIXES = ["avatars/", "clubs/"];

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

function isAllowedImageExt(key: string) {
  const lower = key.toLowerCase();
  return (
    lower.endsWith(".jpg") ||
    lower.endsWith(".jpeg") ||
    lower.endsWith(".png") ||
    lower.endsWith(".webp")
  );
}

function isPublicKey(key: string) {
  const k = normalizeKey(key);
  if (!k) return false;
  if (k.includes("..")) return false;
  if (!PUBLIC_KEY_PREFIXES.some((p) => k.startsWith(p))) return false;
  if (!isAllowedImageExt(k)) return false;
  return true;
}

export const handler = async (event: any) => {
  const body = await validateBody(event, resolveSchema);
  if ((body as any).statusCode) return body;

  const bucket = process.env.UPLOAD_BUCKET;
  if (!bucket) {
    return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);
  }

  const requestedKeys = (body.keys ?? [])
    .map((k: any) => normalizeKey(String(k)))
    .filter(Boolean);

  const dedupedKeys = Array.from(new Set(requestedKeys));
  const safeKeys = dedupedKeys.filter(isPublicKey);
  const rejectedKeys = dedupedKeys.filter((k) => !isPublicKey(k));

  const items = await Promise.all(
    safeKeys.map(async (key) => {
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
        console.log("[public media resolve] failed", {
          key,
          message: e?.message,
          name: e?.name
        });
        return null;
      }
    })
  );

  const finalItems = items.filter(Boolean);

  return json(
    200,
    {
      items: finalItems,
      rejectedKeys,
      expiresIn: READ_EXPIRES_SECONDS
    },
    event
  );
};