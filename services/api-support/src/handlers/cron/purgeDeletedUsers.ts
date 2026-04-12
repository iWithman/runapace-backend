import { ScanCommand, UpdateCommand, QueryCommand, BatchWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubMembersGsiPK } from "@runapace/shared/db/keys";
import { nowISO } from "@runapace/shared/utils/now";
import { chunk } from "@runapace/shared/utils/batch";
import {
  CognitoIdentityProviderClient,
  AdminDeleteUserCommand,
} from "@aws-sdk/client-cognito-identity-provider";

const cognito = new CognitoIdentityProviderClient({
  region: process.env.AWS_REGION
});

function parseUserIdFromUserPK(pk: string) {
  return pk?.startsWith("USER#") ? pk.slice("USER#".length) : pk;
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

async function batchDeleteMemberships(items: any[]) {
  for (const group of chunk(items, 25)) {
    let RequestItems: any = {
      [process.env.CLUB_MEMBERS_TABLE!]: group.map((m: any) => ({
        DeleteRequest: { Key: { PK: m.PK, SK: m.SK } }
      }))
    };

    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await ddb.send(new BatchWriteCommand({ RequestItems }));
      const unprocessed = res.UnprocessedItems ?? {};
      const remaining = unprocessed[process.env.CLUB_MEMBERS_TABLE!];
      if (!remaining?.length) break;
      RequestItems = { [process.env.CLUB_MEMBERS_TABLE!]: remaining };
      await new Promise((r) => setTimeout(r, 50 * (attempt + 1)));
    }
  }
}

export const handler = async () => {
  const now = nowISO();

  let purged = 0;
  let ExclusiveStartKey: any | undefined = undefined;

  do {
    const res = await ddb.send(
      new ScanCommand({
        TableName: process.env.USERS_TABLE!,
        FilterExpression: "deleteStatus = :pending AND purgeAt <= :now",
        ExpressionAttributeValues: {
          ":pending": "pending_delete",
          ":now": now
        },
        ExclusiveStartKey,
        Limit: 1000
      })
    );

    const items = (res.Items ?? []) as any[];
    ExclusiveStartKey = res.LastEvaluatedKey;

    for (const user of items) {
      const userPk = String(user.PK ?? "").trim();
      if (!userPk) continue;

      const userId = String(user.userId ?? "").trim() || parseUserIdFromUserPK(userPk);

      const cognitoUsername = user.cognitoUsername;
      if (cognitoUsername) {
        try {
          await cognito.send(
            new AdminDeleteUserCommand({
              UserPoolId: process.env.COGNITO_USER_POOL_ID!,
              Username: cognitoUsername
            })
          );
        } catch (e) {
          console.warn("purge: cognito delete failed", { cognitoUsername, e });
        }
      }

      if (userId) {
        try {
          const mems = await queryAllMembershipsByUser(userId);
          if (mems.length) await batchDeleteMemberships(mems);
        } catch (e) {
          console.error("purge: membership delete failed", { userId, e });
        }
      }

      await ddb.send(
        new UpdateCommand({
          TableName: process.env.USERS_TABLE!,
          Key: { PK: userPk },
          UpdateExpression: `
            SET #status = :purged, #updatedAt = :now, deleteStatus = :purgedStatus
            REMOVE deletedAt, purgeAt
          `,
          ExpressionAttributeNames: { "#status": "status", "#updatedAt": "updatedAt" },
          ExpressionAttributeValues: {
            ":purged": "purged",
            ":purgedStatus": "purged",
            ":now": now
          }
        })
      );

      purged++;
    }
  } while (ExclusiveStartKey);

  return { ok: true, purged };
};