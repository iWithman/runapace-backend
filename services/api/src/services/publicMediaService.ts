import { S3Client, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const s3 = new S3Client({});

export const READ_EXPIRES_SECONDS = 60 * 60 * 24 * 7;
const PUBLIC_KEY_PREFIXES = ["avatars/", "clubs/"];

export function normalizeMediaKey(input: string) {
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

export function isAllowedImageExt(key: string) {
  const lower = key.toLowerCase();
  return (
    lower.endsWith(".jpg") ||
    lower.endsWith(".jpeg") ||
    lower.endsWith(".png") ||
    lower.endsWith(".webp")
  );
}

export function isPublicMediaKey(key: string) {
  const k = normalizeMediaKey(key);
  if (!k) return false;
  if (k.includes("..")) return false;
  if (!PUBLIC_KEY_PREFIXES.some((p) => k.startsWith(p))) return false;
  if (!isAllowedImageExt(k)) return false;
  return true;
}

export async function signPublicMediaUrl(
  bucket: string,
  rawKey?: string | null
): Promise<string | null> {
  const key = normalizeMediaKey(String(rawKey || ""));
  if (!isPublicMediaKey(key)) return null;

  try {
    return await getSignedUrl(
      s3,
      new GetObjectCommand({
        Bucket: bucket,
        Key: key
      }),
      { expiresIn: READ_EXPIRES_SECONDS }
    );
  } catch (e: any) {
    console.log("[signPublicMediaUrl] failed", {
      key,
      message: e?.message,
      name: e?.name
    });
    return null;
  }
}

export async function signPublicMediaItems(
  bucket: string,
  keys: Array<string | null | undefined>
) {
  const deduped = Array.from(
    new Set(
      keys
        .map((k) => normalizeMediaKey(String(k || "")))
        .filter(Boolean)
        .filter(isPublicMediaKey)
    )
  );

  const items = await Promise.all(
    deduped.map(async (key) => {
      const url = await signPublicMediaUrl(bucket, key);
      return url ? { key, url } : null;
    })
  );

  return items.filter(Boolean) as Array<{ key: string; url: string }>;
}