import {
  UpdateCommand,
  QueryCommand,
  BatchGetCommand,
  TransactWriteCommand
} from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import {
  clubMembersGsiPK,
  clubMembersPK,
  clubMembersSK,
  clubPK,
  userPK
} from "../../../../shared/src/db/keys";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { json } from "../../../../src/middleware/http";
import { nowISO } from "../../../../src/utils/now";
import { chunk } from "../../../../src/utils/batch";

function parseClubIdFromSk(sk: string) {
  return sk?.startsWith("CLUB#") ? sk.slice("CLUB#".length) : sk;
}

function addDaysISO(iso: string, days: number) {
  const ms = new Date(iso).getTime() + days * 24 * 60 * 60 * 1000;
  return new Date(ms).toISOString();
}

async function queryAllMembershipsByUser(userId: string) {
  const out: any[] = [];
  let ExclusiveStartKey: any | undefined = undefined;

  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUB_MEMBERS_TABLE!,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": clubMembersGsiPK(userId) },
        ExclusiveStartKey,
        Limit: 500
      })
    );

    out.push(...(res.Items ?? []));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);

  return out;
}

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const now = nowISO();
  const purgeAt = addDaysISO(now, 30);

  const memberships = await queryAllMembershipsByUser(authed.userId);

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
    }).filter((club) => club.memberCount > 1);

    if (blockingClubs.length > 0) {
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
  }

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

  const activeMemberships = memberships.filter((m) => (m.status ?? "active") === "active");

  const MAX_CLUBS_PER_TX = 12;

  for (const group of chunk(activeMemberships, MAX_CLUBS_PER_TX)) {
    const TransactItems: any[] = [];

    for (const m of group) {
      const clubId = String(m.clubId ?? parseClubIdFromSk(m.GSI1SK || m.SK)).trim();
      if (!clubId) continue;

      TransactItems.push(
        {
          Update: {
            TableName: process.env.CLUB_MEMBERS_TABLE!,
            Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(authed.userId) },
            UpdateExpression: "SET #status = :inactive, leftAt = :t REMOVE GSI_ACTIVE_PK, GSI_ACTIVE_SK",
            ExpressionAttributeNames: { "#status": "status" },
            ExpressionAttributeValues: { ":inactive": "inactive", ":t": now, ":active": "active" },
            ConditionExpression:
              "attribute_exists(PK) AND attribute_exists(SK) AND (#status = :active OR attribute_not_exists(#status))"
          },
        },
        {
          Update: {
            TableName: process.env.CLUBS_TABLE!,
            Key: { PK: clubPK(clubId) },
            UpdateExpression: "SET memberCount = if_not_exists(memberCount, :one) + :negOne",
            ExpressionAttributeValues: { ":negOne": -1, ":one": 1, ":zero": 0 },
            ConditionExpression:
              "attribute_exists(PK) AND (attribute_not_exists(memberCount) OR memberCount > :zero)"
          }
        }
      );
    }

    if (!TransactItems.length) continue;

    try {
      await ddb.send(new TransactWriteCommand({ TransactItems }));
    } catch (e) {
      console.error("deleteMe: deactivate memberships tx failed", {
        userId: authed.userId,
        e
      });
    }
  }

  return json(200, { ok: true, purgeAt }, event);
};