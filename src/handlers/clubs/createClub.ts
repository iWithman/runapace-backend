import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { geohashEncode, geoPrefixLengthForRadiusMiles } from "../../utils/geo";
import { ddb } from "../../db/dynamo";
import {
  clubPK,
  clubMembersPK,
  clubMembersSK,
  clubMembersGsiPK,
  clubMembersGsiSK,
  userPK
} from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { json, errorJson } from "../../middleware/http";
import { validateBody } from "../../middleware/validate";
import { createClubSchema } from "../../schemas/club.schema";
import { nowISO } from "../../utils/now";
import { nanoid } from "nanoid";
import { requireActiveUser } from "../../middleware/requireActiveUser";
import { getClubById } from "../../middleware/requireClubOwner";
import { getSubscriptionOrDefault } from "../../billing/subscriptionRepo";
import { forbidden } from "../../middleware/http";

const lower = (s?: string | null) => (s || "").trim().toLowerCase();
const bibDigits = (s?: string | null) => (s || "").replace(/[^\d]/g, "").trim();
const bibPad6 = (s: string) => s.padStart(6, "0");

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;


    const body = await validateBody(event, createClubSchema);
    if ((body as any).statusCode) return body;

    const clubId = nanoid();
    const createdAt = nowISO();

    const meRes = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) }
      })
    );
    const me = meRes.Item as any | undefined;

    const displayName = me?.displayName ?? null;
    const displayNameLower = lower(displayName);

    const homeCity = me?.homeCity ?? null;
    const homeCityLower = lower(homeCity);

    const avatarKey = me?.avatarKey ?? null;

    const bibId = me?.bibId ?? null;
    const bibNormalized = bibId != null ? bibPad6(bibDigits(String(bibId))) : "";

    const lat = body.lat;
    const lng = body.lng;

    let geoHash: string | null = null;
    let geoHashPrefix: string | null = null;
    let GSI_GEO_PK: string | null = null;
    let GSI_GEO_SK: string | null = null;

    if (typeof lat === "number" && typeof lng === "number") {
      geoHash = geohashEncode(lat, lng, 9);
      const prefixLen = geoPrefixLengthForRadiusMiles(30);
      geoHashPrefix = geoHash.slice(0, prefixLen);
      GSI_GEO_PK = `GEO#${geoHashPrefix}`;
      GSI_GEO_SK = `CLUB#${clubId}`;
    }

    const club = await getClubById(clubId);
    if (!club) return forbidden("Club not found", event);

    const sub = await getSubscriptionOrDefault(clubId, club.ownerUserId);

    const canEnableMemberPosts = sub.plan === "pro";

    if (body.allowMemberPosts && !canEnableMemberPosts) {
      return forbidden("Requires Pro to enable member posts", event);
    }

    const allowMemberPosts = canEnableMemberPosts && !!body.allowMemberPosts;

    const clubItem: any = {
      PK: clubPK(clubId),
      clubId,
      name: body.name,
      homeCity: body.homeCity,
      about: body.about ?? "",
      imageKey: body.imageKey ?? null,
      imageUrl: body.imageUrl ?? null,
      ownerUserId: authed.userId,
      allowMemberPosts,
      visibility: body.visibility ?? "public",
      memberCount: 1,
      meetupLocation: body.meetupLocation,
      schedule: body.schedule,
      experienceLevel: body.experienceLevel ?? [],
      noDrop: body.noDrop ?? false,
      postRunSocial: body.postRunSocial ?? null,
      allowed: body.allowed ?? null,
      createdAt,
      updatedAt: createdAt,
      GSI1PK: `CITY#${body.homeCity}`,
      GSI1SK: `NAME#${body.name.toLowerCase()}#CLUB#${clubId}`,
      lat: typeof lat === "number" ? lat : null,
      lng: typeof lng === "number" ? lng : null,
      geoHash,
      geoHashPrefix
    };

    if (typeof GSI_GEO_PK === "string" && typeof GSI_GEO_SK === "string") {
      clubItem.GSI_GEO_PK = GSI_GEO_PK;
      clubItem.GSI_GEO_SK = GSI_GEO_SK;
    }

    // --- membership item (owner) WITH denormalized fields + GSIs
    const clubName = clubItem.name ?? null;
    const clubImageKey = clubItem.imageKey ?? null;

    const gsi1pk = clubMembersGsiPK(authed.userId);
    const gsi1sk = clubMembersGsiSK(clubId);        

    const gsi2pk = clubPK(clubId);
    const gsi2sk = `NAME#${displayNameLower || "unknown"}#USER#${authed.userId}`;

    const gsi3pk = `${clubPK(clubId)}#CITY#${homeCityLower || "unknown"}`;
    const gsi3sk = `NAME#${displayNameLower || "unknown"}#USER#${authed.userId}`;

    const gsi4pk = clubPK(clubId);
    const gsi4sk = `BIB#${bibNormalized || "none"}#USER#${authed.userId}`;

    const memberItem: any = {
      PK: clubMembersPK(clubId),
      SK: clubMembersSK(authed.userId),
      clubId,
      userId: authed.userId,
      role: "owner",
      status: "active",
      joinedAt: createdAt,
      displayName,
      displayNameLower,
      homeCity,
      homeCityLower,
      avatarKey,
      bibId,
      bibNormalized,
      clubName,
      clubImageKey,

      // GSIs
      GSI1PK: gsi1pk,
      GSI1SK: gsi1sk,

      GSI2PK: gsi2pk,
      GSI2SK: gsi2sk,

      GSI3PK: gsi3pk,
      GSI3SK: gsi3sk,

      GSI4PK: gsi4pk,
      GSI4SK: gsi4sk
    };

    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: process.env.CLUBS_TABLE!, Item: clubItem } },
          {
            Put: {
              TableName: process.env.CLUB_MEMBERS_TABLE!,
              Item: memberItem,
              ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
            }
          }
        ]
      })
    );

    return json(201, { clubId }, event);
  } catch (err: any) {
    console.error("createClub error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to create club", event);
  }
};
