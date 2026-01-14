import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { userPK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { json } from "../../middleware/http";
import { nowISO } from "../../utils/now";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const t = nowISO();

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(authed.userId) },
      UpdateExpression: `
        SET
          #status = :disabled,
          #updatedAt = :t,
          #deletedAt = :t,
          #profileVisibility = :private,
          #showEmail = :false,
          #showPhoneNumber = :false,
          #emailCached = :null,
          #phoneNumberCached = :null
      `,
      ExpressionAttributeNames: {
        "#status": "status",
        "#updatedAt": "updatedAt",
        "#deletedAt": "deletedAt",
        "#profileVisibility": "profileVisibility",
        "#showEmail": "showEmail",
        "#showPhoneNumber": "showPhoneNumber",
        "#emailCached": "emailCached",
        "#phoneNumberCached": "phoneNumberCached"
      },
      ExpressionAttributeValues: {
        ":disabled": "disabled",
        ":t": t,
        ":private": "private",
        ":false": false,
        ":null": null
      },
      ConditionExpression: "attribute_exists(PK)"
    })
  );

  return json(200, { ok: true }, event);
};
