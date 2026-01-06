import { TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { geohashEncode, geoPrefixLengthForRadiusMiles } from "../../utils/geo";
import { ddb } from "../../db/dynamo";
import {
  clubPK,
  clubMembersPK,
  clubMembersSK,
  clubMembersGsiPK,
  clubMembersGsiSK,
} from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { json } from "../../middleware/http";
import { validateBody } from "../../middleware/validate";
import { createClubSchema } from "../../schemas/club.schema";
import { nowISO } from "../../utils/now";
import { nanoid } from "nanoid";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const body = await validateBody(event, createClubSchema);
  if ((body as any).statusCode) return body;

  const clubId = nanoid();
  const createdAt = nowISO();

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

  const clubItem: any = {
    PK: clubPK(clubId),
    clubId,
    name: body.name,
    homeCity: body.homeCity,
    about: body.about ?? "",
    imageKey: body.imageKey ?? null,
    imageUrl: body.imageUrl ?? null,
    ownerUserId: authed.userId,
    allowMemberPosts: body.allowMemberPosts ?? false,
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

  const memberItem = {
    PK: clubMembersPK(clubId),
    SK: clubMembersSK(authed.userId),
    clubId,
    userId: authed.userId,
    role: "owner",
    status: "active",
    joinedAt: createdAt,
    GSI1PK: clubMembersGsiPK(authed.userId),
    GSI1SK: clubMembersGsiSK(clubId)
  };

  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        {
          Put: {
            TableName: process.env.CLUBS_TABLE!,
            Item: clubItem
          }
        },
        {
          Put: {
            TableName: process.env.CLUB_MEMBERS_TABLE!,
            Item: memberItem,
            ConditionExpression:
              "attribute_not_exists(PK) AND attribute_not_exists(SK)"
          }
        }
      ]
    })
  );

  return json(201, { clubId }, event);
};
