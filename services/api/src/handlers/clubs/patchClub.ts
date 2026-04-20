import {
  GetCommand,
  UpdateCommand,
  QueryCommand,
  BatchWriteCommand
} from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubPK } from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { json, errorJson, notFound } from "@runapace/shared/middleware/http";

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
        ":sk": "INVITE#"
      }
    })
  );

  const items = (res.Items || []).filter(
    (x: any) => String(x.status || "pending") === "pending"
  );

  if (!items.length) return;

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
                updatedAt: new Date().toISOString()
              }
            }
          }))
        }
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
    if (!clubId) {
      return errorJson(400, "BAD_REQUEST", "Missing clubId", event);
    }

    const body = JSON.parse(event.body || "{}");

    const {
      name,
      description,
      imageKey,
      homeCity,
      city
    } = body;

    const clubRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) }
      })
    );

    if (!clubRes.Item) return notFound("Club not found", event);

    if (clubRes.Item.ownerUserId !== authed.userId) {
      return errorJson(403, "FORBIDDEN", "Only owner can update club", event);
    }

    const now = new Date().toISOString();

    // Build dynamic update
    let updateExp = "SET updatedAt = :now";
    const values: any = { ":now": now };
    const names: any = {};

    if (name !== undefined) {
      updateExp += ", #name = :name";
      values[":name"] = name;
      names["#name"] = "name";
    }

    if (description !== undefined) {
      updateExp += ", description = :desc";
      values[":desc"] = description;
    }

    if (imageKey !== undefined) {
      updateExp += ", imageKey = :imageKey";
      values[":imageKey"] = imageKey;
    }

    if (homeCity !== undefined) {
      updateExp += ", homeCity = :homeCity";
      values[":homeCity"] = homeCity;
    }

    if (city !== undefined) {
      updateExp += ", city = :city";
      values[":city"] = city;
    }

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) },
        UpdateExpression: updateExp,
        ExpressionAttributeValues: values,
        ExpressionAttributeNames: Object.keys(names).length ? names : undefined,
        ConditionExpression: "attribute_exists(PK)"
      })
    );

    // 🔥 Sync invites AFTER update
    try {
      await syncPendingInvitesForClub({
        clubId,
        clubName: name ?? clubRes.Item.name ?? null,
        clubImageKey: imageKey ?? clubRes.Item.imageKey ?? null,
        homeCity:
          homeCity ??
          city ??
          clubRes.Item.homeCity ??
          clubRes.Item.city ??
          null
      });
    } catch (err) {
      console.error("syncPendingInvitesForClub failed", {
        clubId,
        err
      });
    }

    return json(200, { ok: true }, event);
  } catch (err: any) {
    console.error("updateClub error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to update club", event);
  }
};