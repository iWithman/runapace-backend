import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { json } from "../../middleware/http";
import { decodeCursor, encodeCursor } from "../../db/pagination";
import { requireActiveUser } from "../../middleware/requireActiveUser";

const isDigitsLike = (s: string) => /^[0-9\s\-#]+$/.test(s);
const lower = (s?: string | null) => (s || "").trim().toLowerCase();
const bibOnlyDigits = (s?: string | null) => (s || "").replace(/[^\d]/g, "").trim();
const bibPad = (digits: string) => digits.padStart(6, "0").slice(-6);

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const qRaw = String(event.queryStringParameters?.q ?? "").trim();
  const limit = Math.min(Number(event.queryStringParameters?.limit || 20), 50);
  const cursor = decodeCursor(event.queryStringParameters?.cursor);

  if (!qRaw) {
    return json(200, { items: [], nextCursor: null }, event);
  }

  const byBib = isDigitsLike(qRaw);
  const qLower = lower(qRaw);

  // We store:
  // GSI2PK = MEMBERS, GSI2SK = NAME#<lower>#USER#<id>
  // GSI3PK = MEMBERS, GSI3SK = BIB#<000123>#USER#<id>

  const indexName = byBib ? "GSI3" : "GSI2";
  const pk = "MEMBERS";

  let keyConditionExpression = "GSI3PK = :pk";
  let expressionAttributeValues: any = { ":pk": pk };
  let expressionAttributeNames: any = {};

  if (byBib) {
    const digits = bibOnlyDigits(qRaw);
    const padded = bibPad(digits);
    // prefix search on the BIB#
    keyConditionExpression = "GSI3PK = :pk AND begins_with(GSI3SK, :skPrefix)";
    expressionAttributeValues[":skPrefix"] = `BIB#${padded}`;
  } else {
    keyConditionExpression = "GSI2PK = :pk AND begins_with(GSI2SK, :skPrefix)";
    expressionAttributeValues[":skPrefix"] = `NAME#${qLower}`;
  }

  const res = await ddb.send(
    new QueryCommand({
      TableName: process.env.USERS_TABLE!,
      IndexName: indexName,
      KeyConditionExpression: keyConditionExpression,
      ExpressionAttributeValues: expressionAttributeValues,
      ExpressionAttributeNames: Object.keys(expressionAttributeNames).length
        ? expressionAttributeNames
        : undefined,
      Limit: limit,
      ExclusiveStartKey: cursor
    })
  );

  const items = (res.Items || []).map((u: any) => ({
    userId: u.userId,
    displayName: u.displayName ?? null,
    bibId: u.bibId ?? null,
    avatarKey: u.avatarKey ?? null,
    homeCity: u.homeCity ?? null
  }));

  return json(
    200,
    {
      items,
      nextCursor: encodeCursor(res.LastEvaluatedKey),
    },
    event
  );
};
