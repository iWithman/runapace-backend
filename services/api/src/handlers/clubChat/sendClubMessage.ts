import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { nanoid } from "nanoid";
import { ddb } from "../../../../shared/src/db/dynamo";
import { clubChatMessageSK, clubChatPK } from "../../../../shared/src/db/keys";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { requireClubMember } from "../../../../src/middleware/requireClubMember";
import { badRequest, errorJson, json } from "../../../../src/middleware/http";

function normalizeText(value: unknown) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

export const handler = requireAuth(async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const activeCheck = await requireActiveUser(event, authed.userId);
    if ("statusCode" in activeCheck) return activeCheck;

    const clubId = event.pathParameters?.clubId;
    const userId = event.requestContext.authorizer?.jwt?.claims?.sub;

    if (!clubId) return badRequest("Missing clubId", event);
    if (!userId) return badRequest("Missing user", event);

    const memberCheck = await requireClubMember(clubId, userId, event);
    if (memberCheck) return memberCheck;

    const body = event.body ? JSON.parse(event.body) : {};
    const text = normalizeText(body.text);

    if (!text) return badRequest("Message text is required", event);
    if (text.length > 1000) {
      return badRequest("Message must be 1000 characters or less", event);
    }

    const createdAt = new Date().toISOString();
    const messageId = nanoid(16);

    const claims = event.requestContext.authorizer?.jwt?.claims || {};
    const senderName = String(
      claims.name || claims.given_name || claims.email || "Member"
    ).trim();

    const item = {
      PK: clubChatPK(clubId),
      SK: clubChatMessageSK(createdAt, messageId),
      messageId,
      clubId,
      senderId: userId,
      senderName,
      text,
      type: "text",
      createdAt,
      updatedAt: createdAt,
    };

    await ddb.send(
      new PutCommand({
        TableName: process.env.CLUB_CHAT_TABLE_NAME!,
        Item: item,
        ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)",
      })
    );

    return json(
      200,
      {
        ok: true,
        item,
      },
      event
    );
  } catch (err: any) {
    return errorJson(
      500,
      "INTERNAL_SERVER_ERROR",
      err?.message || "Failed to send message",
      event
    );
  }
});