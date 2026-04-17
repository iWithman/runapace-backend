import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubMembersPK } from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { requireClubMember } from "@runapace/shared/middleware/requireClubMember";
import { badRequest, errorJson, json } from "@runapace/shared/middleware/http";

function clubConnPK(clubId: string) {
  return `CHATCONN#CLUB#${clubId}`;
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event?.pathParameters?.clubId;
    if (!clubId) return badRequest("clubId is required", event);

    const memberCheck = await requireClubMember(clubId, authed.userId, event);
    if ((memberCheck as any)?.statusCode) return memberCheck;

    const [membersRes, onlineRes] = await Promise.all([
      ddb.send(
        new QueryCommand({
          TableName: process.env.CLUB_MEMBERS_TABLE!,
          KeyConditionExpression: "PK = :pk",
          ExpressionAttributeValues: {
            ":pk": clubMembersPK(clubId),
            ":active": "active",
          },
          ExpressionAttributeNames: {
            "#status": "status",
          },
          FilterExpression:
            "#status = :active AND attribute_exists(chatJoinedAt)",
        })
      ),
      ddb.send(
        new QueryCommand({
          TableName: process.env.CHAT_CONNECTIONS_TABLE!,
          KeyConditionExpression: "PK = :pk",
          ExpressionAttributeValues: {
            ":pk": clubConnPK(clubId),
          },
        })
      ),
    ]);

    const chatMemberCount = membersRes.Items?.length ?? 0;

    const uniqueOnlineUserIds = new Set(
      (onlineRes.Items ?? [])
        .map((it: any) => String(it?.userId || "").trim())
        .filter(Boolean)
    );

    const onlineCount = uniqueOnlineUserIds.size;

    return json(
      200,
      {
        ok: true,
        chatMemberCount,
        onlineCount,
      },
      event
    );
  } catch (err: any) {
    return errorJson(
      500,
      "INTERNAL_SERVER_ERROR",
      err?.message || "Failed to get club chat meta",
      event
    );
  }
};