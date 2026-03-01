import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { clubPK } from "../../db/keys";
import { json, notFound } from "../../middleware/http";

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
  // IMPORTANT: don't return "allowed" publicly if that means gatekeeping rules/admin flags
  // allowed: item.allowed ?? null,
  lat: typeof item.lat === "number" ? item.lat : null,
  lng: typeof item.lng === "number" ? item.lng : null,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt
});

export const handler = async (event: any) => {
  const clubId = event.pathParameters?.clubId as string;

  const res = await ddb.send(
    new GetCommand({ TableName: process.env.CLUBS_TABLE!, Key: { PK: clubPK(clubId) } })
  );

  if (!res.Item) return notFound("Club not found", event);

  // Optional: if you support private clubs, hide details unless visibility is public
  const visibility = res.Item.visibility ?? "public";
  if (visibility !== "public") {
    // return limited info or notFound
    return notFound("Club not found", event);
  }

  return json(200, { club: toClubDetailsDto(res.Item) }, event);
};