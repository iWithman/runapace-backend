import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubMembersPK, clubMembersSK } from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { requireClubMember } from "@runapace/shared/middleware/requireClubMember";
import { badRequest, errorJson, json } from "@runapace/shared/middleware/http";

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

    const now = new Date().toISOString();

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.CLUB_MEMBERS_TABLE!,
        Key: {
          PK: clubMembersPK(clubId),
          SK: clubMembersSK(authed.userId),
        },
        UpdateExpression:
          "SET chatNotificationsEnabled = :t, chatJoinedAt = if_not_exists(chatJoinedAt, :now)",
        ExpressionAttributeValues: {
          ":t": true,
          ":now": now,
        },
        ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)",
      })
    );

    return json(200, { ok: true, enabled: true }, event);
  } catch (err: any) {
    return errorJson(
      500,
      "INTERNAL_SERVER_ERROR",
      err?.message || "Failed to join chat alerts",
      event
    );
  }
};