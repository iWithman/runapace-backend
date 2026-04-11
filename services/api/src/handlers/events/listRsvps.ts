import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { rsvpPK } from "../../../../shared/src/db/keys";
import { decodeCursor, encodeCursor } from "../../../../src/utils/cursor";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { forbidden, json } from "../../../../src/middleware/http";
import { getUserRole } from "../../../../src/services/authzService";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const clubId = event.pathParameters?.clubId as string;
  const eventId = event.pathParameters?.eventId as string;

  const role = await getUserRole(clubId, authed.userId);
  if (role === "none") return forbidden("Members only", event);

  const limit = Math.min(Number(event.queryStringParameters?.limit || 50), 100);
  const cursor = decodeCursor(event.queryStringParameters?.cursor);

  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.EVENT_RSVPS_TABLE!,
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": rsvpPK(eventId) },
      Limit: limit,
      ExclusiveStartKey: cursor
    })
  );

  return json(200, { items: res.Items || [], nextCursor: encodeCursor(res.LastEvaluatedKey) }, event);
};
