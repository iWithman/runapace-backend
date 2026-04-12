import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubChatPK } from "@runapace/shared/db/keys";
import { requireAuth } from '@runapace/shared/middleware/requireAuth';
import { requireActiveUser } from '@runapace/shared/middleware/requireActiveUser';
import { requireClubMember } from "@runapace/shared/middleware/requireClubMember";
import { badRequest } from "@runapace/shared/middleware/http";
import { decodeCursor, encodeCursor } from '@runapace/shared/lib/pagination';

export const handler = requireAuth(async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const activeCheck = await requireActiveUser(event, authed.userId );
    if ("statusCode" in activeCheck) return activeCheck;

    const clubId = event.pathParameters?.clubId;
    const userId = event.requestContext.authorizer?.jwt?.claims?.sub;

    if (!clubId) return badRequest("Missing clubId", event);
    if (!userId) return badRequest("Missing user", event);

    const memberCheck = await requireClubMember(clubId, userId, event);
    if (memberCheck) return memberCheck;

    const qs = event.queryStringParameters || {};
    const limit = Math.min(Math.max(Number(qs.limit || 30), 1), 50);
    const cursor = decodeCursor(qs.cursor);

    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUB_CHAT_TABLE_NAME!,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: {
          ":pk": clubChatPK(clubId),
        },
        ExclusiveStartKey: cursor,
        Limit: limit,
        ScanIndexForward: false,
      })
    );

    const items = (res.Items || []).reverse();

    return json(
      200,
      {
        ok: true,
        items,
        nextCursor: res.LastEvaluatedKey
          ? encodeCursor(res.LastEvaluatedKey)
          : null,
      },
      event
    );
  } catch (err: any) {
    return errorJson(
      500,
      "INTERNAL_SERVER_ERROR",
      err?.message || "Failed to list messages",
      event
    );
  }
});