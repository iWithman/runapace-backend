import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { forbidden, json, unauthorized } from "../../middleware/http";
import { getUserId, isAdmin } from "../../lib/auth";
import { decodeCursor, encodeCursor } from "../../lib/pagination";

const TABLE = process.env.FEEDBACK_TABLE!;
const GSI_STATUS = process.env.FEEDBACK_GSI_STATUS || "GSI2_STATUS";

export async function handler(event: any) {
  const userId = getUserId(event);
  if (!userId) return unauthorized();
  if (!isAdmin(event)) return forbidden("Admin only");

  const qs = event?.queryStringParameters ?? {};
  const limit = Math.min(Math.max(parseInt(qs.limit ?? "30", 10), 1), 100);
  const cursor = decodeCursor(qs.cursor ?? null);

  const status = (qs.status ?? "new").toLowerCase();

  // Uses GSI2 by status (triage queue)
  const resp = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: GSI_STATUS,
      KeyConditionExpression: "GSI2PK = :pk",
      ExpressionAttributeValues: {
        ":pk": `STATUS#${status}`,
      },
      ScanIndexForward: false,
      Limit: limit,
      ExclusiveStartKey: cursor,
    })
  );

  return json(200, {
    ok: true,
    items: resp.Items ?? [],
    nextCursor: encodeCursor(resp.LastEvaluatedKey),
  });
}
