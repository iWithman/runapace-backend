import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { clubPK } from "../../../../shared/src/db/keys";
import { json, notFound } from "../../../../src/middleware/http";

const toClubDetailsDto = (item: any) => ({
  clubId: item.clubId,
  ownerUserId: item.ownerUserId,
  name: item.name,
  homeCity: item.homeCity ?? item.city ?? null,
  about: item.about ?? "",
  imageKey: item.imageKey ?? null,
  imageUrl: item.imageUrl ?? null,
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

  if (!clubId) return notFound("Club not found", event);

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

  return json(200, { club: toClubDetailsDto(item) }, event);
};