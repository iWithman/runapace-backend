import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../services/shared/src/db/dynamo";

export async function nextBibId(): Promise<number> {
  const res = await ddb.send(
    new UpdateCommand({
      TableName: process.env.COUNTERS_TABLE!,
      Key: { PK: "COUNTER#USER_BIB" },
      UpdateExpression: "ADD #v :inc",
      ExpressionAttributeNames: {
        "#v": "value",
      },
      ExpressionAttributeValues: {
        ":inc": 1,
      },
      ReturnValues: "UPDATED_NEW",
    })
  );

  return res.Attributes!.value;
}
