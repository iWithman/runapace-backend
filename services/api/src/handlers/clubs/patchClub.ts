import { UpdateCommand, GetCommand } from "@aws-sdk/lib-dynamodb";
import { geohashEncode } from "../../../../src/utils/geo";
import { ddb } from "../../../../shared/src/db/dynamo";
import { clubPK, userPK } from "../../../../shared/src/db/keys";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { badRequest, forbidden, json, notFound, errorJson } from "../../../../src/middleware/http";
import { validateBody } from "../../../../src/middleware/validate";
import { patchClubSchema } from "../../../../src/schemas/club.schema";
import { requirePermission } from "../../../../src/services/authzService";
import { nowISO } from "../../../../src/utils/now";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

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
    const club = clubRes.Item as any | undefined;
    if (!club) return notFound("Club not found", event);

    // If allowMemberPosts toggle is being changed, require ownerPlan=pro (owner-centric billing)
    let ownerPlan: "free" | "pro" = "free";
    if (body.allowMemberPosts !== undefined) {
      const ownerId = String(club.ownerUserId ?? "");
      if (!ownerId) return errorJson(500, "INTERNAL_ERROR", "Club missing ownerUserId", event);

      const ownerRes = await ddb.send(
        new GetCommand({
          TableName: process.env.USERS_TABLE!,
          Key: { PK: userPK(ownerId) },
          ProjectionExpression: "#ownerPlan",
          ExpressionAttributeNames: { "#ownerPlan": "ownerPlan" },
        })
      );
      ownerPlan = ((ownerRes.Item as any)?.ownerPlan ?? "free") as "free" | "pro";

      if (ownerPlan !== "pro" && body.allowMemberPosts === true) {
        return forbidden("Requires Pro to enable member posts", event);
      }
    }

    const updatedAt = nowISO();
    const sets: string[] = ["#updatedAt = :updatedAt"];
    const names: any = { "#updatedAt": "updatedAt" };
    const values: any = { ":updatedAt": updatedAt };

    const setField = (key: string, val: any) => {
      names[`#${key}`] = key;
      values[`:${key}`] = val;
      sets.push(`#${key} = :${key}`);
    };

    // Geo updates (don’t set GSI_GEO_* to null)
    if (body.lat !== undefined || body.lng !== undefined) {
      if (typeof body.lat !== "number" || typeof body.lng !== "number") {
        return badRequest("lat and lng must both be numbers", event);
      }

      const geoHash = geohashEncode(body.lat, body.lng, 9);

      const prefixLen = 4;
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
      setField("GSI1SK", `NAME#${String(body.name).toLowerCase()}#CLUB#${clubId}`);
    }

    if (body.homeCity !== undefined) {
      setField("homeCity", body.homeCity);
      setField("GSI1PK", `CITY#${body.homeCity}`);
    }

    if (body.about !== undefined) setField("about", body.about);
    if (body.imageKey !== undefined) setField("imageKey", body.imageKey);
    if (body.imageUrl !== undefined) setField("imageUrl", body.imageUrl);

    if (body.allowMemberPosts !== undefined) {
      setField("allowMemberPosts", ownerPlan === "pro" ? !!body.allowMemberPosts : false);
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
        ExpressionAttributeValues: values
      })
    );

    return json(200, { ok: true }, event);
  } catch (err) {
    console.error("patchClub error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to update club", event);
  }
};
