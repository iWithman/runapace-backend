import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { nanoid } from "nanoid";

import { ddb } from "../../../../shared/src/db/dynamo";
import {
  clubPK,
  clubMembersPK,
  clubMembersSK,
  clubMembersGsiPK,
  clubMembersGsiSK,
  userPK
} from "../../../../shared/src/db/keys";

import { geohashEncode } from "../../../../src/utils/geo";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { json, errorJson, forbidden, planLimit } from "../../../../src/middleware/http";
import { validateBody } from "../../../../src/middleware/validate";
import { createClubSchema } from "../../../../src/schemas/club.schema";
import { nowISO } from "../../../../src/utils/now";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { putClubActivity } from "../../../../api-feed/src/services/clubFeedService";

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

    const createdAt = nowISO();
    const clubId = nanoid();

    const meRes = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) },
        ProjectionExpression:
          "#userId, #displayName, #homeCity, #avatarKey, #bibId, #ownerPlan, #ownedClubCount",
        ExpressionAttributeNames: {
          "#userId": "userId",
          "#displayName": "displayName",
          "#homeCity": "homeCity",
          "#avatarKey": "avatarKey",
          "#bibId": "bibId",
          "#ownerPlan": "ownerPlan",
          "#ownedClubCount": "ownedClubCount"
        }
      })
    );

    const me = meRes.Item as any | undefined;
    const ownerPlan = ((me?.ownerPlan ?? "free") as "free" | "pro");

    const ownedClubCount = Number((meRes.Item as any)?.ownedClubCount ?? 0);

    const limit = ownerPlan === "pro" ? 3 : 1;

    if (ownedClubCount >= limit) {
      return planLimit(
        ownerPlan === "pro"
          ? "Pro plan allows up to 3 clubs."
          : "Free plan allows 1 club. Upgrade to Pro to create up to 3 clubs.",
        {
          feature: "clubs",
          plan: ownerPlan,
          limit,
          used: ownedClubCount,
          period: "total"
        },
        event
      );
    }

    const displayName = me?.displayName ?? "Runner";
    const displayNameLower = lower(displayName);

    const homeCity = me?.homeCity ?? null;
    const homeCityLower = lower(homeCity);

    const avatarKey = me?.avatarKey ?? null;

    const bibId = me?.bibId ?? null;
    const bibNormalized = bibId != null ? bibPad6(bibDigits(String(bibId))) : "";

    // Geo (optional)
    const lat = body.lat;
    const lng = body.lng;

    let geoHash: string | null = null;
    let geoHashPrefix: string | null = null;
    let GSI_GEO_PK: string | null = null;
    let GSI_GEO_SK: string | null = null;

    if (typeof lat === "number" && typeof lng === "number") {
      geoHash = geohashEncode(lat, lng, 9);
      const GEO_PK_PREFIX_LEN = 4; 
      geoHashPrefix = geoHash.slice(0, GEO_PK_PREFIX_LEN);
      GSI_GEO_PK = `GEO#${geoHashPrefix}`;
      GSI_GEO_SK = `CLUB#${clubId}`;
    }

    const allowMemberPosts = ownerPlan === "pro" ? !!body.allowMemberPosts : false;
    if (body.allowMemberPosts && ownerPlan !== "pro") {
      return forbidden("Requires Pro to enable member posts", event);
    }

    const USERS_TABLE = process.env.USERS_TABLE!;

    const userRes = await ddb.send(
      new GetCommand({
        TableName: USERS_TABLE,
        Key: { PK: userPK(authed.userId) }
      })
    );
    const user = userRes.Item as any | undefined;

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

      // Search indexes
      GSI1PK: `CITY#${body.homeCity}`,
      GSI1SK: `NAME#${String(body.name).toLowerCase()}#CLUB#${clubId}`,

      GSI_OWNER_PK: userPK(authed.userId),
      GSI_OWNER_SK: clubPK(clubId),

      lat: typeof lat === "number" ? lat : null,
      lng: typeof lng === "number" ? lng : null,
      geoHash,
      geoHashPrefix
    };

    // Only set geo index if we have it (avoid NULL type mismatch)
    if (typeof GSI_GEO_PK === "string" && typeof GSI_GEO_SK === "string") {
      clubItem.GSI_GEO_PK = GSI_GEO_PK;
      clubItem.GSI_GEO_SK = GSI_GEO_SK;
    }

    // Membership item (owner)
    const clubName = clubItem.name ?? null;
    const clubImageKey = clubItem.imageKey ?? null;
    const clubImageUrl = clubItem.imageUrl ?? null;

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
      clubImageUrl,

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

    // Atomic: create club + membership + increment ownedClubCount
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: process.env.CLUBS_TABLE!,
              Item: clubItem,
              ConditionExpression: "attribute_not_exists(PK)"
            }
          },
          {
            Put: {
              TableName: process.env.CLUB_MEMBERS_TABLE!,
              Item: memberItem,
              ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
            }
          },
          {
            Update: {
              TableName: process.env.USERS_TABLE!,
              Key: { PK: userPK(authed.userId) },
              UpdateExpression: "SET #occ = if_not_exists(#occ, :zero) + :inc",
              ExpressionAttributeNames: { "#occ": "ownedClubCount" },
              ExpressionAttributeValues: { ":zero": 0, ":inc": 1 }
            }
          }
        ]
      })
    );

    try {
      await putClubActivity({
        clubId,
        clubName: body.name,
        clubImageKey: null, 
        clubImageUrl: null,
        type: "NEW_MEMBER",
        createdAtISO: createdAt,
        actorUserId: authed.userId,
        actorDisplayName: displayName ?? "Runner",
        actorAvatarKey: user?.avatarKey ?? null,
        actorAvatarUrl: user?.avatarUrl ?? null,
        route: `/clubs/${clubId}/members/${authed.userId}`,
        metadata: { action: "club_created" }
      });
    } catch (e) {
      console.error("club feed write failed (club create):", e);
    }


    return json(201, { clubId }, event);
  } catch (err: any) {
    console.error("createClub error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to create club", event);
  }
};
