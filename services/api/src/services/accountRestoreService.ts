import { GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import {
  clubMembersGsiPK,
  clubMembersPK,
  clubMembersSK,
  clubPK,
  userPK,
} from "../db/keys";

function chunk<T>(arr: T[], size: number) {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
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
        Limit: 500,
      })
    );

    out.push(...(res.Items ?? []));
    ExclusiveStartKey = res.LastEvaluatedKey;
  } while (ExclusiveStartKey);

  return out;
}

function parseClubId(m: any) {
  const direct = String(m.clubId ?? "").trim();
  if (direct) return direct;

  const fromGsi = String(m.GSI1SK ?? "").trim();
  if (fromGsi.startsWith("CLUB#")) return fromGsi.slice("CLUB#".length);

  const fromSk = String(m.SK ?? "").trim();
  if (fromSk.startsWith("CLUB#")) return fromSk.slice("CLUB#".length);

  return "";
}

export async function restorePendingDeleteUser(params: {
  userId: string;
  now: string;
}) {
  const { userId, now } = params;

  const userRes = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(userId) },
      ProjectionExpression: "#status, deleteStatus, purgeAt, profileVisibility",
      ExpressionAttributeNames: {
        "#status": "status",
      },
    })
  );

  const user = userRes.Item as any;
  if (!user) {
    return { restored: false as const, reason: "not_found" as const };
  }

  const status = String(user.status ?? "active");
  const deleteStatus = String(user.deleteStatus ?? "");
  const purgeAt = user.purgeAt ? String(user.purgeAt) : undefined;

  const isPendingDelete =
    status === "pending_delete" || deleteStatus === "pending_delete";

  if (!isPendingDelete) {
    return { restored: false as const, reason: "not_pending" as const };
  }

  if (!purgeAt || purgeAt <= now) {
    return { restored: false as const, reason: "expired" as const };
  }

  const memberships = await queryAllMembershipsByUser(userId);

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(userId) },
      UpdateExpression: `
        SET
          #status = :active,
          #updatedAt = :t,
          #profileVisibility = :public
        REMOVE
          #deletedAt, #purgeAt, #deleteStatus
      `,
      ExpressionAttributeNames: {
        "#status": "status",
        "#updatedAt": "updatedAt",
        "#profileVisibility": "profileVisibility",
        "#deletedAt": "deletedAt",
        "#purgeAt": "purgeAt",
        "#deleteStatus": "deleteStatus",
      },
      ExpressionAttributeValues: {
        ":active": "active",
        ":t": now,
        ":public": "public",
      },
      ConditionExpression:
        "attribute_exists(PK) AND (attribute_exists(purgeAt) AND purgeAt > :tCheck)",
      ExpressionAttributeValues: {
        ":active": "active",
        ":t": now,
        ":public": "public",
        ":tCheck": now,
      },
    })
  );

  const inactiveMemberships = memberships.filter(
    (m) => (m.status ?? "active") === "inactive"
  );

  const MAX_CLUBS_PER_TX = 12;

  for (const group of chunk(inactiveMemberships, MAX_CLUBS_PER_TX)) {
    const TransactItems: any[] = [];

    for (const m of group) {
      const clubId = parseClubId(m);
      if (!clubId) continue;

      TransactItems.push(
        {
          Update: {
            TableName: process.env.CLUB_MEMBERS_TABLE!,
            Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(userId) },
            UpdateExpression: `
              SET #status = :active,
                  #updatedAt = :t,
                  GSI_ACTIVE_PK = :apk,
                  GSI_ACTIVE_SK = :ask
              REMOVE #leftAt
            `,
            ExpressionAttributeNames: {
              "#status": "status",
              "#updatedAt": "updatedAt",
              "#leftAt": "leftAt",
            },
            ExpressionAttributeValues: {
              ":active": "active",
              ":inactive": "inactive",
              ":t": now,
              ":apk": clubPK(clubId),
              ":ask": `USER#${userId}`,
            },
            ConditionExpression:
              "attribute_exists(PK) AND attribute_exists(SK) AND #status = :inactive",
          },
        },
        {
          Update: {
            TableName: process.env.CLUBS_TABLE!,
            Key: { PK: clubPK(clubId) },
            UpdateExpression:
              "SET memberCount = if_not_exists(memberCount, :z) + :inc",
            ExpressionAttributeValues: {
              ":z": 0,
              ":inc": 1,
            },
            ConditionExpression: "attribute_exists(PK)",
          },
        }
      );
    }

    if (!TransactItems.length) continue;

    try {
      await ddb.send(new TransactWriteCommand({ TransactItems }));
    } catch (e) {
      console.error("restorePendingDeleteUser: memberships tx failed", {
        userId,
        e,
      });
    }
  }

  return { restored: true as const };
}