import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { geoPrefixesCoveringRadius, haversineMiles } from "../../utils/geo";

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
  distanceMiles: number;
};

const toClubCard = (item: any) => ({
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
  meetupLocation: item.meetupLocation ?? null,
  lat: typeof item.lat === "number" ? item.lat : null,
  lng: typeof item.lng === "number" ? item.lng : null,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt
});

export async function queryNearbyClubs(params: {
  lat: number;
  lng: number;
  radiusMiles: number;
  limit: number;
  excludeClubIds?: Set<string>;
}) : Promise<ClubCard[]> {
  const { lat, lng } = params;
  const radiusMiles = Math.min(Math.max(params.radiusMiles, 1), 200);
  const limit = Math.min(Math.max(params.limit, 1), 100);
  const exclude = params.excludeClubIds ?? new Set<string>();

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
        Limit: 200
      })
    );

    for (const item of res.Items || []) {
      const clubId = item?.clubId;
      if (!clubId) continue;
      if (exclude.has(clubId)) continue;
      if (seen.has(clubId)) continue;
      seen.add(clubId);
      candidates.push(item);
    }
  }

  return candidates
    .filter((c) => typeof c.lat === "number" && typeof c.lng === "number")
    .map((c) => {
      const distanceMiles = haversineMiles(lat, lng, c.lat, c.lng);
      return { ...toClubCard(c), distanceMiles: Number(distanceMiles.toFixed(2)) };
    })
    .filter((c) => c.distanceMiles <= radiusMiles)
    .sort((a, b) => a.distanceMiles - b.distanceMiles)
    .slice(0, limit);
}
