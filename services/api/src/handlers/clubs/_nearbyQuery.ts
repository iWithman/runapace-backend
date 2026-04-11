import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { geoPrefixesCoveringRadius, haversineMiles } from "../../../../src/utils/geo";
import { signPublicMediaUrl } from "../../../../src/services/publicMediaService";

type ClubStatus = "active" | "inactive";

type ClubCard = {
  clubId: string;
  ownerUserId?: string;
  name: string;
  homeCity: string | null;
  about: string;
  imageKey: string | null;
  imageUrl: string | null;
  memberCount: number;
  allowMemberPosts: boolean;
  visibility: "public" | "private" | string;
  meetupLocation: any | null;
  lat: number | null;
  lng: number | null;
  createdAt?: string;
  updatedAt?: string;

  status?: ClubStatus;
  deleteStatus?: string | null;
  purgeAt?: string | null;

  distanceMiles: number;
};

const toClubCard = async (
  item: any,
  bucket: string
): Promise<Omit<ClubCard, "distanceMiles">> => ({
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
  meetupLocation: item.meetupLocation ?? null,
  lat: typeof item.lat === "number" ? item.lat : null,
  lng: typeof item.lng === "number" ? item.lng : null,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
  status: (item.status ?? "active") as ClubStatus,
  deleteStatus: item.deleteStatus ?? null,
  purgeAt: item.purgeAt ?? null
});

function isDiscoverableForNearby(item: any) {
  const status = String(item?.status ?? "active");
  const deleteStatus = String(item?.deleteStatus ?? "");
  const visibility = String(item?.visibility ?? "public");

  if (status !== "active") return false;
  if (deleteStatus === "pending_delete") return false;
  if (visibility !== "public") return false;

  return true;
}

export async function queryNearbyClubs(params: {
  lat: number;
  lng: number;
  radiusMiles: number;
  limit: number;
  excludeClubIds?: Set<string>;
}): Promise<ClubCard[]> {
  const { lat, lng } = params;
  const radiusMiles = Math.min(Math.max(params.radiusMiles, 1), 200);
  const limit = Math.min(Math.max(params.limit, 1), 100);
  const exclude = params.excludeClubIds ?? new Set<string>();

  const bucket = process.env.UPLOAD_BUCKET;
  if (!bucket) {
    throw new Error("Missing UPLOAD_BUCKET");
  }

  const geoPKs = geoPrefixesCoveringRadius(lat, lng, radiusMiles);

  const seen = new Set<string>();
  const candidates: any[] = [];

  for (const pk of geoPKs) {
    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUBS_TABLE!,
        IndexName: "GSI_GEO",
        KeyConditionExpression: "GSI_GEO_PK = :pk",
        ExpressionAttributeValues: { ":pk": pk },
        Limit: 200,
        ProjectionExpression:
          "clubId, ownerUserId, #name, homeCity, city, about, imageKey, memberCount, allowMemberPosts, visibility, #status, deleteStatus, purgeAt, meetupLocation, lat, lng, createdAt, updatedAt",
        ExpressionAttributeNames: { "#name": "name", "#status": "status" }
      })
    );

    for (const item of res.Items || []) {
      const clubId = item?.clubId;
      if (!clubId) continue;
      if (exclude.has(clubId)) continue;
      if (seen.has(clubId)) continue;
      if (!isDiscoverableForNearby(item)) continue;
      seen.add(clubId);
      candidates.push(item);
    }
  }

  const withUrls = await Promise.all(
    candidates
      .filter((c) => typeof c.lat === "number" && typeof c.lng === "number")
      .map(async (c) => {
        const distanceMiles = haversineMiles(lat, lng, c.lat, c.lng);
        const base = await toClubCard(c, bucket);
        return {
          ...base,
          distanceMiles: Number(distanceMiles.toFixed(2))
        };
      })
  );

  return withUrls
    .filter((c) => c.distanceMiles <= radiusMiles)
    .sort((a, b) => a.distanceMiles - b.distanceMiles)
    .slice(0, limit);
}