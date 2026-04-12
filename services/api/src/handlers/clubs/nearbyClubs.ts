import { json, errorJson } from "@runapace/shared/middleware/http";
import { queryNearbyClubs } from "./_nearbyQuery";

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

  const items = await queryNearbyClubs({ lat, lng, radiusMiles, limit });

  return json(200, { items, nextCursor: null }, event);
};
