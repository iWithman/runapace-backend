import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { json, errorJson } from "../../../../src/middleware/http";
import { savedPK } from "../../../../shared/src/db/keys";
import { decodeCursor, encodeCursor, parseLimit } from "../../../../src/utils/cursor";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const limit = parseLimit(event?.queryStringParameters?.limit, 20, 50);
    const cursor = decodeCursor(event?.queryStringParameters?.cursor);

    const q = await ddb.send(
      new QueryCommand({
        TableName: process.env.SAVED_CLUBS_TABLE!,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
        ExpressionAttributeValues: {
          ":pk": savedPK(authed.userId),
          ":prefix": "SAVED#"
        },
        Limit: limit,
        ExclusiveStartKey: cursor,
        ScanIndexForward: false
      })
    );

    const items = (q.Items ?? []).map((s: any) => ({
      clubId: s.clubId,
      name: s.clubName ?? null,
      homeCity: s.homeCity ?? null,
      imageUrl: s.imageUrl ?? null,
      imageKey: s.imageKey ?? null,
      tagline: s.tagline ?? null,
      memberCount: s.memberCount ?? 0,
      savedAt: s.savedAt ?? null
    }));

    return json(
      200,
      { items, nextCursor: encodeCursor(q.LastEvaluatedKey) },
      event
    );
  } catch (err) {
    console.error("listMySaved error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to list saved clubs", event);
  }
};
