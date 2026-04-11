import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { geoPrefixesCoveringRadius, haversineMiles, toClubCardDTO } from "../../../../src/utils/geo";

const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));

type ClubStatus = "active" | "inactive";

function isDiscoverableClub(it: any) {
  const status: ClubStatus = (it?.status ?? "active") as ClubStatus;
  const deleteStatus = String(it?.deleteStatus ?? "").trim();
  const visibility = String(it?.visibility ?? "public").trim();
  if (status !== "active") return false;
  if (deleteStatus === "pending_delete") return false;
  if (visibility !== "public") return false;

  return true;
}

export async function getSuggestedClubs(params: {
  lat: number | null;
  lng: number | null;
  excludeClubIds?: Set<string>;
  radiusMiles?: number;
  limit?: number;
}) {
  const { lat, lng } = params;
  if (lat == null || lng == null) return [];

  const radiusMiles = clamp(params.radiusMiles ?? 15, 1, 100);
  const limit = clamp(params.limit ?? 10, 1, 20);
  const exclude = params.excludeClubIds ?? new Set<string>();

  const geoPKs = geoPrefixesCoveringRadius(lat, lng, radiusMiles);

  const chunks = await Promise.all(
    geoPKs.slice(0, 25).map(async (pk) => {
      const resp = await ddb.send(
        new QueryCommand({
          TableName: process.env.CLUBS_TABLE!,
          IndexName: "GSI_GEO",
          KeyConditionExpression: "GSI_GEO_PK = :pk",
          ExpressionAttributeValues: { ":pk": pk },
          Limit: 25,
          ScanIndexForward: false,
          ProjectionExpression:
            "PK, clubId, #name, homeCity, city, about, imageKey, memberCount, allowMemberPosts, visibility, #status, deleteStatus, purgeAt, lat, lng, createdAt, updatedAt",
          ExpressionAttributeNames: { "#name": "name", "#status": "status" }
        })
      );
      return resp.Items || [];
    })
  );

  const merged = chunks.flat();

  const map = new Map<string, any>();
  for (const it of merged) {
    const clubId = it.clubId || (it.PK ? String(it.PK).replace("CLUB#", "") : null);
    if (!clubId) continue;
    if (exclude.has(clubId)) continue;

    if (!isDiscoverableClub(it)) continue;

    if (!map.has(clubId)) map.set(clubId, it);
  }

  const withDist = Array.from(map.values())
    .map((it) => {
      const cLat = it.lat ?? it.homeLat ?? it.locationLat ?? null;
      const cLng = it.lng ?? it.homeLng ?? it.locationLng ?? null;
      if (cLat == null || cLng == null) return null;

      const miles = haversineMiles(lat, lng, Number(cLat), Number(cLng));
      return { it, miles };
    })
    .filter(Boolean) as { it: any; miles: number }[];

  const filtered = withDist
    .filter((x) => x.miles <= radiusMiles + 0.25)
    .sort((a, b) => a.miles - b.miles)
    .slice(0, limit)
    .map((x) => ({
      ...toClubCardDTO(x.it),
      distanceMiles: Math.round(x.miles * 10) / 10
    }));

  return filtered;
}