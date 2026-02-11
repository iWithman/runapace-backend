// src/handlers/me/deleteMe.handler.ts
import { UpdateCommand, QueryCommand, BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { clubMembersGsiPK, clubPK, userPK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { json } from "../../middleware/http";
import { nowISO } from "../../utils/now";
import { chunk } from "../../utils/batch";

function parseClubIdFromSk(sk: string) {
  return sk?.startsWith("CLUB#") ? sk.slice("CLUB#".length) : sk;
}

function addDaysISO(iso: string, days: number) {
  const ms = new Date(iso).getTime() + days * 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString();
}

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const now = nowISO();
  const purgeAt = addDaysISO(now, 30);

  const membershipsRes = await ddb.send(
    new QueryCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": clubMembersGsiPK(authed.userId) },
      Limit: 500
    })
  );

  const memberships = (membershipsRes.Items || []) as any[];

  const ownedActive = memberships.filter(
    (m) => (m.status ?? "active") === "active" && String(m.role ?? "member") === "owner"
  );

  if (ownedActive.length > 0) {
    const clubIds = Array.from(
      new Set(
        ownedActive
          .map((m) => String(m.clubId ?? parseClubIdFromSk(m.GSI1SK || m.SK)))
          .filter(Boolean)
      )
    );

    const clubMap = new Map<string, any>();

    for (const group of chunk(clubIds, 100)) {
      const res = await ddb.send(
        new BatchGetCommand({
          RequestItems: {
            [process.env.CLUBS_TABLE!]: {
              Keys: group.map((clubId) => ({ PK: clubPK(clubId) }))
            }
          }
        })
      );

      const clubs = (res.Responses?.[process.env.CLUBS_TABLE!] ?? []) as any[];
      for (const c of clubs) {
        const id = String(c.clubId ?? c.PK?.replace("CLUB#", ""));
        if (id) clubMap.set(id, c);
      }
    }

    const blockingClubs = clubIds.map((clubId) => {
      const c = clubMap.get(clubId) || {};
      return {
        clubId,
        name: c.name ?? null,
        homeCity: c.homeCity ?? c.city ?? null,
        imageKey: c.imageKey ?? null,
        imageUrl: c.imageUrl ?? null,
        memberCount: c.memberCount ?? 0
      };
    });

    return {
      statusCode: 409,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ok: false,
        code: "OWNERSHIP_TRANSFER_REQUIRED",
        message: "You must transfer ownership of your clubs before deleting your account.",
        clubs: blockingClubs
      })
    };
  }

  try {
    await ddb.send(
      new UpdateCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) },
        UpdateExpression: `
          SET
            #status = :pending,
            #deleteStatus = :pending,
            #updatedAt = :t,
            #deletedAt = :t,
            #purgeAt = :purgeAt,
            #profileVisibility = :private,
            #showEmail = :false,
            #showPhoneNumber = :false,
            #emailCached = :null,
            #phoneNumberCached = :null
        `,
        ExpressionAttributeNames: {
          "#status": "status",
          "#deleteStatus": "deleteStatus",
          "#updatedAt": "updatedAt",
          "#deletedAt": "deletedAt",
          "#purgeAt": "purgeAt",
          "#profileVisibility": "profileVisibility",
          "#showEmail": "showEmail",
          "#showPhoneNumber": "showPhoneNumber",
          "#emailCached": "emailCached",
          "#phoneNumberCached": "phoneNumberCached"
        },
        ExpressionAttributeValues: {
          ":pending": "pending_delete",
          ":t": now,
          ":purgeAt": purgeAt,
          ":private": "private",
          ":false": false,
          ":null": null
        },
        ConditionExpression:
          "attribute_exists(PK) AND (attribute_not_exists(deleteStatus) OR deleteStatus <> :pending)"
      })
    );
  } catch (error) {
    console.warn("deleteMe update failed:", error);
    throw error;
  }

  return json(200, { ok: true, purgeAt }, event);
};
