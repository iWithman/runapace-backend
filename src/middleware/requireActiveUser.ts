import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { userPK } from "../db/keys";
import { forbidden } from "./http";

export async function requireActiveUser(event: any, userId: string) {
  const res = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(userId) },
      ProjectionExpression: "#status",
      ExpressionAttributeNames: { "#status": "status" },
    })
  );

  const status = (res.Item as any)?.status ?? "active";
  if (status !== "active") return forbidden("Account disabled", event);

  return { ok: true };
}
