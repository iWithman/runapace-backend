import {
  UpdateCommand,
  GetCommand,
  QueryCommand,
  BatchWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { geohashEncode } from "@runapace/shared/utils/geo";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubPK, userPK } from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import {
  badRequest,
  forbidden,
  json,
  notFound,
  errorJson,
} from "@runapace/shared/middleware/http";
import { validateBody } from "@runapace/shared/middleware/validate";
import { patchClubSchema } from "@runapace/shared/schemas/club.schema";
import { requirePermission } from "@runapace/shared/services/authzService";
import { nowISO } from "@runapace/shared/utils/now";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";

async function syncPendingInvitesForClub(params: {
  clubId: string;
  clubName: string | null;
  clubImageKey: string | null;
  homeCity: string | null;
}) {
  const { clubId, clubName, clubImageKey, homeCity } = params;

  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.CLUB_INVITES_TABLE!,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
      ExpressionAttributeValues: {
        ":pk": `CLUB#${clubId}`,
        ":sk": "INVITE#",
      },
    })
  );

  const items = (res.Items || []).filter(
    (x: any) => String(x.status || "pending") === "pending"
  );

  if (!items.length) return;

  const now = nowISO();

  for (let i = 0; i < items.length; i += 25) {
    const slice = items.slice(i, i + 25);

    await ddb.send(
      new BatchWriteCommand({
        RequestItems: {
          [process.env.CLUB_INVITES_TABLE!]: slice.map((item: any) => ({
            PutRequest: {
              Item: {
                ...item,
                clubName,
                clubImageKey,
                homeCity,
                updatedAt: now,
              },
            },
          })),
        },
      })
    );
  }
}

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

    let ownerPlan: "free" | "pro" = "free";

    if (body.allowMemberPosts !== undefined) {
      const ownerId = String(club.ownerUserId ?? "");
      if (!ownerId) {
        return errorJson(
          500,
          "INTERNAL_ERROR",
          "Club missing ownerUserId",
          event
        );
      }

      const ownerRes = await ddb.send(
        new GetCommand({
          TableName: process.env.USERS_TABLE!,
          Key: { PK: userPK(ownerId) },
          ProjectionExpression: "#ownerPlan",
          ExpressionAttributeNames: { "#ownerPlan": "ownerPlan" },
        })
      );

      ownerPlan = ((ownerRes.Item as any)?.ownerPlan ?? "free") as
        | "free"
        | "pro";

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

    if (body.lat !== undefined || body.lng !== undefined) {
      if (typeof body.lat !== "number" || typeof body.lng !== "number") {
        return badRequest("lat and lng must both be numbers", event);
      }

      const geoHash = geohashEncode(body.lat, body.lng, 9);
      const geoHashPrefix = geoHash.slice(0, 4);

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
      setField(
        "allowMemberPosts",
        ownerPlan === "pro" ? !!body.allowMemberPosts : false
      );
    }

    if (body.visibility !== undefined) setField("visibility", body.visibility);
    if (body.meetupLocation !== undefined) setField("meetupLocation", body.meetupLocation);
    if (body.schedule !== undefined) setField("schedule", body.schedule);
    if (body.experienceLevel !== undefined) {
      setField("experienceLevel", body.experienceLevel ?? []);
    }
    if (body.noDrop !== undefined) setField("noDrop", body.noDrop ?? false);
    if (body.postRunSocial !== undefined) {
      setField("postRunSocial", body.postRunSocial ?? null);
    }
    if (body.allowed !== undefined) setField("allowed", body.allowed ?? null);

    const updateRes = await ddb.send(
      new UpdateCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) },
        UpdateExpression: `SET ${sets.join(", ")}`,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
        ConditionExpression: "attribute_exists(PK)",
        ReturnValues: "ALL_NEW",
      })
    );

    const updatedClub = updateRes.Attributes as any;

    try {
      await syncPendingInvitesForClub({
        clubId,
        clubName: updatedClub.name ?? null,
        clubImageKey: updatedClub.imageKey ?? null,
        homeCity: updatedClub.homeCity ?? updatedClub.city ?? null,
      });
    } catch (err) {
      console.error("syncPendingInvitesForClub failed", {
        clubId,
        err,
      });
    }

    return json(
      200,
      {
        ok: true,
        club: updatedClub,
      },
      event
    );
  } catch (err) {
    console.error("patchClub error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to update club", event);
  }
};