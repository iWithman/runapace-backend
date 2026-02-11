import { ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { userPK } from "../../db/keys";
import { nowISO } from "../../utils/now";
import {
  CognitoIdentityProviderClient,
  AdminDeleteUserCommand,
} from "@aws-sdk/client-cognito-identity-provider";

const cognito = new CognitoIdentityProviderClient({ region: process.env.AWS_REGION || "us-east-1" });

export const handler = async () => {
  const now = nowISO();

  const res = await ddb.send(new ScanCommand({
    TableName: process.env.USERS_TABLE!,
    FilterExpression: "deleteStatus = :pending AND purgeAt <= :now",
    ExpressionAttributeValues: {
      ":pending": "pending_delete",
      ":now": now
    },
    Limit: 1000
  }));

  const items = (res.Items ?? []) as any[];

  for (const user of items) {
    const cognitoUsername = user.cognitoUsername; // store this in user record at signup time!
    if (cognitoUsername) {
      await cognito.send(new AdminDeleteUserCommand({
        UserPoolId: process.env.COGNITO_USER_POOL_ID!,
        Username: cognitoUsername
      }));
    }

    await ddb.send(new UpdateCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: u.PK },
      UpdateExpression: `
        SET #status = :purged, #updatedAt = :now, deleteStatus = :purgedStatus
        REMOVE deletedAt, purgeAt
      `,
      ExpressionAttributeNames: { "#status": "status", "#updatedAt": "updatedAt" },
      ExpressionAttributeValues: { ":purged": "purged", ":purgedStatus": "purged", ":now": now },
    }));
  }

  return { ok: true, purged: items.length };
};
