import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { clubPK } from "../../../../shared/src/db/keys";
import { json, notFound, errorJson } from "../../../../src/middleware/http";
import { signPublicMediaUrl } from "../../../../src/services/publicMediaService";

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
  visibilityBeforeDelete: item.visibilityBeforeDelete ?? null,
  meetupLocation: item.meetupLocation ?? null,
  schedule: item.schedule ?? null,
  experienceLevel: item.experienceLevel ?? [],
  noDrop: !!item.noDrop,
  postRunSocial: item.postRunSocial ?? null,
  allowed: item.allowed ?? null,
  lat: typeof item.lat === "number" ? item.lat : null,
  lng: typeof item.lng === "number" ? item.lng : null,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt
});

export const handler = async (event: any) => {
  const clubId = event.pathParameters?.clubId as string;
  const bucket = process.env.UPLOAD_BUCKET;

  if (!bucket) {
    return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);
  }

  const res = await ddb.send(
    new GetCommand({
      TableName: process.env.CLUBS_TABLE!,
      Key: { PK: clubPK(clubId) }
    })
  );

  if (!res.Item) return notFound("Club not found", event);

  const club = await toClubDetailsDto(res.Item, bucket);
  return json(200, { club }, event);
};