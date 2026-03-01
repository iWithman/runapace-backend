import { UpdateCommand, QueryCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import {
  clubMembersGsiPK,
  clubMembersPK,
  clubMembersSK,
  clubPK,
  userPK,
} from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { json, errorJson } from "../../middleware/http";
import { nowISO } from "../../utils/now";
import { chunk } from "../../utils/batch";
import {
  CognitoIdentityProviderClient,
  AdminEnableUserCommand,
} from "@aws-sdk/client-cognito-identity-provider";

const cognito = new CognitoIdentityProviderClient({
  region: process.env.AWS_REGION || "us-east-1"
});

async function enableCognitoUser(username: string) {
  await cognito.send(
    new AdminEnableUserCommand({
      UserPoolId: process.env.COGNITO_USER_POOL_ID!,
      Username: username
    })
  );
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

function parseClubId(m: any) {
  const direct = String(m.clubId ?? "").trim();
  if (direct) return direct;

  const fromGsi = String(m.GSI1SK ?? "").trim();
  if (fromGsi.startsWith("CLUB#")) return fromGsi.slice("CLUB#".length);

  const fromSk = String(m.SK ?? "").trim();
  if (fromSk.startsWith("CLUB#")) return fromSk.slice("CLUB#".length);

  return "";
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const now = nowISO();

    const memberships = await queryAllMembershipsByUser(authed.userId);

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) },
        UpdateExpression: `
          SET
            #status = :active,
            #updatedAt = :t
          REMOVE
            #deletedAt, #purgeAt, #deleteStatus
        `,
        ExpressionAttributeNames: {
          "#status": "status",
          "#updatedAt": "updatedAt",
          "#deletedAt": "deletedAt",
          "#purgeAt": "purgeAt",
          "#deleteStatus": "deleteStatus"
        },
        ExpressionAttributeValues: {
          ":active": "active",
          ":t": now
        },
        ConditionExpression: "attribute_exists(PK) AND attribute_exists(purgeAt) AND purgeAt > :t",
      })
    );

    const cognitoUsername =
      (authed as any).cognitoUsername || (authed as any).username || (authed as any).sub;

    if (cognitoUsername) {
      try {
        await enableCognitoUser(String(cognitoUsername));
      } catch (e) {
        console.warn("restoreMe: cognito enable failed", { e });
      }
    } else {
      console.warn("restoreMe: missing cognito username; skipping enable");
    }

    const inactiveMemberships = memberships.filter((m) => (m.status ?? "active") === "inactive");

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
              Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(authed.userId) },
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
                "#leftAt": "leftAt"
              },
              ExpressionAttributeValues: {
                ":active": "active",
                ":inactive": "inactive",
                ":t": now,
                ":apk": clubPK(clubId),
                ":ask": `USER#${authed.userId}`
              },
              ConditionExpression:
                "attribute_exists(PK) AND attribute_exists(SK) AND #status = :inactive"
            }
          },
          {
            Update: {
              TableName: process.env.CLUBS_TABLE!,
              Key: { PK: clubPK(clubId) },
              UpdateExpression: "SET memberCount = if_not_exists(memberCount, :z) + :inc",
              ExpressionAttributeValues: { ":z": 0, ":inc": 1 },
              ConditionExpression: "attribute_exists(PK)"
            }
          }
        );
      }

      if (!TransactItems.length) continue;

      try {
        await ddb.send(new TransactWriteCommand({ TransactItems }));
      } catch (e) {
        console.error("restoreMe: reactivate memberships tx failed", {
          userId: authed.userId,
          e
        });
      }
    }

    return json(200, { ok: true }, event);
  } catch (err: any) {
    console.error("restoreMe error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to restore account", event);
  }
};