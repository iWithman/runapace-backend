import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { badRequest, forbidden, json, notFound, unauthorized } from "@runapace/shared/middleware/http";
import { getClaims, getUserId, isAdmin } from "@runapace/shared/lib/auth";

const TABLE = process.env.FEEDBACK_TABLE!;
const GSI_ID = process.env.FEEDBACK_GSI_ID || "GSI3_FEEDBACKID";

export async function handler(event: any) {

  console.log(
  "admin claims",
  JSON.stringify(getClaims(event), null, 2)
);
  const userId = getUserId(event);
  if (!userId) return unauthorized("Unauthorized", event);
  if (!isAdmin(event)) return forbidden("Admin only", event);

  const feedbackId = event?.pathParameters?.feedbackId;
  if (!feedbackId) return badRequest("Missing feedbackId", event);

  const resp = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: GSI_ID,
      KeyConditionExpression: "GSI3PK = :pk",
      ExpressionAttributeValues: {
        ":pk": `FEEDBACKID#${feedbackId}`,
      },
      Limit: 1,
      ScanIndexForward: false,
    })
  );

  const item = (resp.Items ?? [])[0];
  if (!item) return notFound("Not found", event);

  return json(
    200,
    {
      ok: true,
      item,
    },
    event
  );
}