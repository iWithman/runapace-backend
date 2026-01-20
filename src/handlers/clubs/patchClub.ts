import { UpdateCommand, GetCommand } from "@aws-sdk/lib-dynamodb";
import { geohashEncode, geoPrefixesCoveringRadius, geoPrefixLengthForRadiusMiles } from "../../utils/geo";
import { ddb } from "../../db/dynamo";
import { clubPK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { badRequest, forbidden, json, notFound } from "../../middleware/http";
import { validateBody } from "../../middleware/validate";
import { patchClubSchema } from "../../schemas/club.schema";
import { requirePermission } from "../../services/authzService";
import { nowISO } from "../../utils/now";
import { requireActiveUser } from "../../middleware/requireActiveUser";
import { getClubById } from "../../middleware/requireClubOwner";
import { getSubscriptionOrDefault } from "../../billing/subscriptionRepo";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;


  const clubId = event.pathParameters?.clubId as string;

  const authz = await requirePermission(clubId, authed.userId, "manage");
  if (!authz.ok) return forbidden("Requires owner/admin", event);

  const body = await validateBody(event, patchClubSchema);
  if ((body as any).statusCode) return body;

  const clubRes = await ddb.send(
    new GetCommand({
      TableName: process.env.CLUBS_TABLE!,
      Key: { PK: clubPK(clubId) },
    })
  );
  if (!clubRes.Item) return notFound("Club not found", event);

  const updatedAt = nowISO();
  const sets: string[] = ["#updatedAt = :updatedAt"];
  const names: any = { "#updatedAt": "updatedAt" };
  const values: any = { ":updatedAt": updatedAt };

  const setField = (key: string, val: any) => {
    names[`#${key}`] = key;
    values[`:${key}`] = val;
    sets.push(`#${key} = :${key}`);
  };

  if (body.lat !== undefined || body.lng !== undefined) {
    if (typeof body.lat !== "number" || typeof body.lng !== "number") {
      return badRequest("lat and lng must both be numbers", event);
    }

    const geoHash = geoPrefixesCoveringRadius(body.lat, body.lng, 9);
    const prefixLen = geoPrefixLengthForRadiusMiles(30);
    const geoHashPrefix = geoHash.slice(0, prefixLen);

    setField("lat", body.lat);
    setField("lng", body.lng);
    setField("geoHash", geoHash);
    setField("geoHashPrefix", geoHashPrefix);
    setField("GSI_GEO_PK", `GEO#${geoHashPrefix}`);
    setField("GSI_GEO_SK", `CLUB#${clubId}`);
  }

  if (body.name !== undefined) {
    setField("name", body.name);
    setField("GSI1SK", `NAME#${body.name.toLowerCase()}#CLUB#${clubId}`);
  }

  if (body.homeCity !== undefined) {
    setField("homeCity", body.homeCity);
    setField("GSI1PK", `CITY#${body.homeCity}`);
  }

  if (body.about !== undefined) setField("about", body.about);
  if (body.imageKey !== undefined) setField("imageKey", body.imageKey);
  if (body.imageUrl !== undefined) setField("imageUrl", body.imageUrl);
  if (body.allowMemberPosts !== undefined) {
    if (body.allowMemberPosts === true) {
      const club = await getClubById(clubId);
      if (!club) return forbidden("Club not found", event);

      const sub = await getSubscriptionOrDefault(clubId, club.ownerUserId);
      if (sub.plan !== "pro") {
        return forbidden("Requires Pro to enable member posts", event);
      }
    }

    setField("allowMemberPosts", body.allowMemberPosts);
  }

  if (body.visibility !== undefined) setField("visibility", body.visibility);

  if (body.meetupLocation !== undefined) setField("meetupLocation", body.meetupLocation);
  if (body.schedule !== undefined) setField("schedule", body.schedule);

  if (body.experienceLevel !== undefined) setField("experienceLevel", body.experienceLevel ?? []);
  if (body.noDrop !== undefined) setField("noDrop", body.noDrop ?? false);
  if (body.postRunSocial !== undefined) setField("postRunSocial", body.postRunSocial ?? null);
  if (body.allowed !== undefined) setField("allowed", body.allowed ?? null);

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.CLUBS_TABLE!,
      Key: { PK: clubPK(clubId) },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    })
  );

  return json(200, { ok: true }, event);
};
