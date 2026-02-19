import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { errorJson, json } from "../../middleware/http";
import { validateBody } from "../../middleware/validate";
import { resolveSchema } from "../../schemas/media.schema";

const s3 = new S3Client({});

const READ_EXPIRES_SECONDS = 60 * 60 * 24 * 7;

const PUBLIC_KEY_PREFIXES = [
  "avatars/",
];

function isPublicKey(key: string) {
  const k = String(key || "").trim();
  if (!k) return false;

  if (k.includes("..")) return false;

  const okPrefix = PUBLIC_KEY_PREFIXES.some((p) => k.startsWith(p));
  if (!okPrefix) return false;

  const lower = k.toLowerCase();
  const okExt =
    lower.endsWith(".jpg") ||
    lower.endsWith(".jpeg") ||
    lower.endsWith(".png") ||
    lower.endsWith(".webp");

  return okExt;
}

export const handler = async (event: any) => {
  const body = await validateBody(event, resolveSchema);
  if ((body as any).statusCode) return body;

  const bucket = process.env.UPLOAD_BUCKET;
  if (!bucket) return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);

  const keys = (body.keys ?? []).map((k: any) => String(k)).filter(Boolean);

  const safeKeys = keys.filter(isPublicKey);


  const items = await Promise.all(
    safeKeys.map(async (key) => {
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
