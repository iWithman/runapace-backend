import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { badRequest, forbidden, json, notFound } from "@runapace/shared/middleware/http";
import { nowISO } from '@runapace/shared/utils/now';
import { ddb } from "@runapace/shared/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { userPK } from "@runapace/shared/db/keys";


function requirePlatformAdmin(authed: any) {
  const role =
    (authed as any)?.claims?.["custom:role"] ||
    (authed as any)?.role ||
    null;

  return role === "platform-admin";
}

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  if (!requirePlatformAdmin(authed)) {
    return forbidden("Requires platform admin", event);
  }

  const targetUserId = event.pathParameters?.userId as string;
  if (!targetUserId) return badRequest("Missing userId", event);

  const existing = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(targetUserId) },
    })
  );

  if (!existing.Item) return notFound("User not found", event);

  const now = nowISO();

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(targetUserId) },
      UpdateExpression: "SET #status = :s, #updatedAt = :t",
      ExpressionAttributeNames: {
        "#status": "status",
        "#updatedAt": "updatedAt"
      },
      ExpressionAttributeValues: {
        ":s": "disabled", 
        ":t": now
      },
      ConditionExpression: "attribute_exists(PK)",
    })
  );

  return json(200, { ok: true, userId: targetUserId, status: "disabled" }, event);
};
