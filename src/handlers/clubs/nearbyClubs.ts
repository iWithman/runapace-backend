import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { json, errorJson } from "../../middleware/http";
import { geoPrefixesCoveringRadius, haversineMiles } from "../../utils/geo";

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
})


export const handler = async (event: any) => {
  const lat = Number(event.queryStringParameters?.lat);
  const lng = Number(event.queryStringParameters?.lng);
  const radiusMiles = Number(event.queryStringParameters?.radiusMiles ?? 30);
  const limit = Math.min(Number(event.queryStringParameters?.limit ?? 50), 100);

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return errorJson(400, "BAD_REQUEST", "lat and lng are required numbers", event);
  }
  if (!Number.isFinite(radiusMiles) || radiusMiles <= 0 || radiusMiles > 200) {
    return errorJson(400, "BAD_REQUEST", "radiusMiles must be between 1 and 200", event);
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
      })
    );

    for (const item of res.Items || []) {
      if (!item?.clubId || seen.has(item.clubId)) continue;
      seen.add(item.clubId);
      candidates.push(item);
    }
  }

  const items = candidates
    .filter((c) => typeof c.lat === "number" && typeof c.lng === "number")
    .map((c) => {
      const distanceMiles = haversineMiles(lat, lng, c.lat, c.lng);
      return { ...toClubCard(c), distanceMiles: Number(distanceMiles.toFixed(2)) };
    })
    .filter((c) => c.distanceMiles <= radiusMiles)
    .sort((a, b) => a.distanceMiles - b.distanceMiles)
    .slice(0, limit);

  return json(200, { items, nextCursor: null }, event);
};
