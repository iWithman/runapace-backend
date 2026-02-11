import { UpdateCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { clubMembersGsiPK, clubMembersPK, clubMembersSK, userPK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { json } from "../../middleware/http";
import { nowISO } from "../../utils/now";
import {
  CognitoIdentityProviderClient,
  AdminEnableUserCommand,
} from "@aws-sdk/client-cognito-identity-provider";

const cognito = new CognitoIdentityProviderClient({ region: process.env.AWS_REGION || "us-east-1" });

async function enableCognitoUser(cognitoUsername: string) {
  await cognito.send(new AdminEnableUserCommand({
    UserPoolId: process.env.COGNITO_USER_POOL_ID!,
    Username: cognitoUsername,
  }));
}

function isBefore(aISO: string, bISO: string) {
  return new Date(aISO).getTime() < new Date(bISO).getTime();
}

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const now = nowISO();

  // 1) load memberships (same as delete)
  const membershipsRes = await ddb.send(new QueryCommand({
    TableName: process.env.CLUB_MEMBERS_TABLE!,
    IndexName: "GSI1",
    KeyConditionExpression: "GSI1PK = :pk",
    ExpressionAttributeValues: { ":pk": clubMembersGsiPK(authed.userId) },
    Limit: 500
  }));
  const memberships = (membershipsRes.Items || []) as any[];

  // 2) restore user (only if within purge window)
  //    We can do this with a conditional update:
  await ddb.send(new UpdateCommand({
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
      "#deleteStatus": "deleteStatus",
    },
    ExpressionAttributeValues: {
      ":active": "active",
      ":t": now,
    },
    // only allow restore if purgeAt exists and is in the future
    ConditionExpression: "attribute_exists(PK) AND attribute_exists(purgeAt) AND purgeAt > :t"
  }));

  // 3) re-enable cognito
  await enableCognitoUser(authed.cognitoUsername);

  // 4) restore memberships (optional, but usually desired)
  for (const m of memberships) {
    const clubId = String(m.clubId ?? "").trim() || String(m.GSI1SK || m.SK).replace("CLUB#", "");
    if (!clubId) continue;

    await ddb.send(new UpdateCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(authed.userId) },
      UpdateExpression: `
        SET
          #status = :active,
          #updatedAt = :t
        REMOVE #leftAt
      `,
      ExpressionAttributeNames: {
        "#status": "status",
        "#updatedAt": "updatedAt",
        "#leftAt": "leftAt",
      },
      ExpressionAttributeValues: {
        ":active": "active",
        ":t": now,
      },
      ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
    }));
  }

  return json(200, { ok: true }, event);
};
