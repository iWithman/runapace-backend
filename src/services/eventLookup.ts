import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { eventPK } from "../db/keys";

export const lookupEventById = async (clubId: string, eventId: string) => {
  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.EVENTS_TABLE!,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": eventPK(clubId) },
    })
  );

  const item = (res.Items || []).find((it: any) => String(it.SK || "").includes(`#${eventId}`));
  return item || null;
};
