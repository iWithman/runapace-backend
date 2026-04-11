import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";

export async function findUserIdByEmailLower(emailLower: string): Promise<string | null> {
  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.USERS_TABLE!,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: {
        ":pk": `EMAIL#${emailLower}`
      },
      Limit: 1
    })
  );

  const item = (res.Items || [])[0] as any;
  return item?.userId ?? null;
}
