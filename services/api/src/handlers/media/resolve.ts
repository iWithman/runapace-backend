import { S3Client, GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { errorJson, json } from "@runapace/shared/middleware/http";
import { validateBody } from "@runapace/shared/middleware/validate";
import { resolveSchema } from "@runapace/shared/schemas/media.schema";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";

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

async function objectExists(bucket: string, key: string) {
  try {
    await s3.send(
      new HeadObjectCommand({
        Bucket: bucket,
        Key: key
      })
    );
    return true;
  } catch (e: any) {
    console.log("[auth media resolve] missing object", {
      key,
      message: e?.message,
      name: e?.name,
      statusCode: e?.$metadata?.httpStatusCode
    });
    return false;
  }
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

  const items: Array<{ key: string; url: string }> = [];
  const rejectedKeys: string[] = [];

  for (const key of keys) {
    const exists = await objectExists(bucket, key);

    if (!exists) {
      rejectedKeys.push(key);
      continue;
    }

    try {
      const url = await getSignedUrl(
        s3,
        new GetObjectCommand({
          Bucket: bucket,
          Key: key
        }),
        { expiresIn: READ_EXPIRES_SECONDS }
      );

      items.push({ key, url });
    } catch (e: any) {
      console.log("[auth media resolve] sign failed", {
        key,
        message: e?.message,
        name: e?.name
      });
      rejectedKeys.push(key);
    }
  }

  return json(200, {
    items,
    rejectedKeys,
    expiresIn: READ_EXPIRES_SECONDS
  }, event);
};