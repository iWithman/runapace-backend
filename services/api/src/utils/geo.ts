const BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz";
const BITS = [16, 8, 4, 2, 1];

export const haversineMiles = (lat1: number, lon1: number, lat2: number, lon2: number) => {
  const toRad = (v: number) => (v * Math.PI) / 180;
  const R = 3958.7613; 
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
};

export const geohashEncode = (lat: number, lon: number, precision: number) => {
  let idx = 0;
  let bit = 0;
  let evenBit = true;
  let geohash = "";

  let latMin = -90,
    latMax = 90;
  let lonMin = -180,
    lonMax = 180;

  while (geohash.length < precision) {
    if (evenBit) {
      const mid = (lonMin + lonMax) / 2;
      if (lon >= mid) {
        idx |= BITS[bit];
        lonMin = mid;
      } else {
        lonMax = mid;
      }
    } else {
      const mid = (latMin + latMax) / 2;
      if (lat >= mid) {
        idx |= BITS[bit];
        latMin = mid;
      } else {
        latMax = mid;
      }
    }

    evenBit = !evenBit;

    if (bit < 4) {
      bit++;
    } else {
      geohash += BASE32[idx];
      bit = 0;
      idx = 0;
    }
  }

  return geohash;
};

type Bounds = { latMin: number; latMax: number; lonMin: number; lonMax: number };

const geohashBounds = (hash: string): Bounds => {
  let evenBit = true;
  let latMin = -90,
    latMax = 90;
  let lonMin = -180,
    lonMax = 180;

  for (const c of hash) {
    const cd = BASE32.indexOf(c);
    for (let maskIdx = 0; maskIdx < 5; maskIdx++) {
      const mask = BITS[maskIdx];
      if (evenBit) {
        const mid = (lonMin + lonMax) / 2;
        if (cd & mask) lonMin = mid;
        else lonMax = mid;
      } else {
        const mid = (latMin + latMax) / 2;
        if (cd & mask) latMin = mid;
        else latMax = mid;
      }
      evenBit = !evenBit;
    }
  }

  return { latMin, latMax, lonMin, lonMax };
};

const boundsCenter = (b: Bounds) => ({
  lat: (b.latMin + b.latMax) / 2,
  lon: (b.lonMin + b.lonMax) / 2,
});

export const geoPrefixLengthForRadiusMiles = (radiusMiles: number) => {
  if (radiusMiles <= 3) return 6;
  if (radiusMiles <= 10) return 5;
  if (radiusMiles <= 30) return 4;
  return 3;
};

const GEO_PK_PREFIX_LEN = 4;

export const geoPrefixesCoveringRadius = (lat: number, lon: number, radiusMiles: number) => {
  const centerHash = geohashEncode(lat, lon, GEO_PK_PREFIX_LEN);

  const b = geohashBounds(centerHash);
  const c = boundsCenter(b);

  const latStep = b.latMax - b.latMin;
  const lonStep = b.lonMax - b.lonMin;

  const milesPerDegLat = 69;
  const milesPerDegLon = 69 * Math.cos((lat * Math.PI) / 180);

  const cellHeightMiles = Math.abs(latStep) * milesPerDegLat;
  const cellWidthMiles = Math.abs(lonStep) * milesPerDegLon;

  const stepMiles = Math.max(1, Math.min(cellHeightMiles, cellWidthMiles));
  const rings = Math.max(1, Math.ceil(radiusMiles / stepMiles));

  const hashes = new Set<string>();

  for (let dy = -rings; dy <= rings; dy++) {
    for (let dx = -rings; dx <= rings; dx++) {
      const la = c.lat + dy * latStep;
      const lo = c.lon + dx * lonStep;
      hashes.add(geohashEncode(la, lo, GEO_PK_PREFIX_LEN));
    }
  }

  return Array.from(hashes).map((h) => `GEO#${h}`);
};




export const toClubCardDTO = (item: any) => ({
  clubId: item.clubId,
  name: item.name,
  homeCity: item.homeCity ?? item.city ?? null,
  about: item.about ?? "",
  imageKey: item.imageKey ?? null,
  imageUrl: item.imageUrl ?? null,
  memberCount: item.memberCount ?? 0,
  allowMemberPosts: !!item.allowMemberPosts,
  visibility: (item.visibility ?? "public") as "public" | "private",
  status: item.status ?? "active",
  deleteStatus: item.deleteStatus ?? null,
  deletedAt: item.deletedAt ?? null,
  purgeAt: item.purgeAt ?? null,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt
});

const pad6 = (n: number) => String(Math.max(0, n | 0)).padStart(6, "0");

export function clubGeoKeys(lat: number, lng: number, memberCount: number, clubId: string) {
  const prefix4 = geohashEncode(lat, lng, 4);
  return {
    GSI_GEO_PK: `GEO#${prefix4}`,
    GSI_GEO_SK: `CLUB#${pad6(memberCount)}#${clubId}`
  };
}
