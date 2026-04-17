import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubPK } from "@runapace/shared/db/keys";
import { errorJson, json, notFound } from "@runapace/shared/middleware/http";
import { signPublicMediaUrl } from "@runapace/shared/services/publicMediaService";

const toClubDetailsDto = async (item: any, bucket: string) => ({
  clubId: item.clubId,
  ownerUserId: item.ownerUserId,
  name: item.name,
  homeCity: item.homeCity ?? item.city ?? null,
  about: item.about ?? "",
  imageKey: item.imageKey ?? null,
  imageUrl: await signPublicMediaUrl(bucket, item.imageKey),
  memberCount: item.memberCount ?? 0,
  allowMemberPosts: !!item.allowMemberPosts,
  visibility: item.visibility ?? "public",
  status: (item.status ?? "active") as "active" | "inactive",
  deleteStatus: item.deleteStatus ?? null,
  purgeAt: item.purgeAt ?? null,
  meetupLocation: item.meetupLocation ?? null,
  schedule: item.schedule ?? null,
  experienceLevel: item.experienceLevel ?? [],
  noDrop: !!item.noDrop,
  postRunSocial: item.postRunSocial ?? null,
  lat: typeof item.lat === "number" ? item.lat : null,
  lng: typeof item.lng === "number" ? item.lng : null,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt
});

export const handler = async (event: any) => {
  const clubId = String(event.pathParameters?.clubId ?? "").trim();
  const bucket = process.env.UPLOAD_BUCKET;

  if (!clubId) return notFound("Club not found", event);

  if (!bucket) return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);

  const res = await ddb.send(
    new GetCommand({
      TableName: process.env.CLUBS_TABLE!,
      Key: { PK: clubPK(clubId) }
    })
  );

  const item = res.Item;
  if (!item) return notFound("Club not found", event);

  if ((item.status ?? "active") !== "active") {
    return notFound("Club not found", event);
  }

  if (item.deleteStatus && item.deleteStatus !== "active") {
    return notFound("Club not found", event);
  }

  const club = await toClubDetailsDto(res.Item, bucket);
  return json(200, { club }, event);
};