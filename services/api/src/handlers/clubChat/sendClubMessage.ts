import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { nanoid } from "nanoid";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubChatMessageSK, clubChatPK, userPK } from "@runapace/shared/db/keys";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { requireActiveUser } from "@runapace/shared/middleware/requireActiveUser";
import { requireClubMember } from "@runapace/shared/middleware/requireClubMember";
import { badRequest, errorJson, json } from "@runapace/shared/middleware/http";
import { signPublicMediaUrl } from "@runapace/shared/services/publicMediaService";

function normalizeText(value: unknown) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

async function getSenderProfile(userId: string) {
  try {
    if (!process.env.USERS_TABLE) return undefined;

    const res = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE,
        Key: { PK: userPK(userId) }
      })
    );

    return res.Item as any | undefined;
  } catch (err) {
    console.error("[http-send] getSenderProfile failed", err);
    return undefined;
  }
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const activeCheck = await requireActiveUser(event, authed.userId);
    if (activeCheck && "statusCode" in activeCheck) return activeCheck;

    const clubId = event.pathParameters?.clubId;
    const userId = authed.userId;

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

    const bucket = process.env.UPLOAD_BUCKET;
    if (!bucket) {
      return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);
    }

    const createdAt = new Date().toISOString();
    const messageId = nanoid(16);

    const sender = await getSenderProfile(userId);

    const senderName = String(
      sender?.displayName ||
        sender?.name ||
        sender?.preferred_username ||
        sender?.email ||
        "Member"
    ).trim();

    const senderAvatarKey =
      typeof sender?.avatarKey === "string" ? sender.avatarKey.trim() : "";

    const senderAvatarUrl = senderAvatarKey
      ? await signPublicMediaUrl(bucket, senderAvatarKey)
      : null;

    const item = {
      PK: clubChatPK(clubId),
      SK: clubChatMessageSK(createdAt, messageId),
      messageId,
      clubId,
      senderId: userId,
      senderName,
      senderAvatarKey: senderAvatarKey || null,
      text,
      type: "text",
      createdAt,
      updatedAt: createdAt
    };

    await ddb.send(
      new PutCommand({
        TableName: process.env.CLUB_CHAT_TABLE_NAME!,
        Item: item,
        ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
      })
    );

    const responseItem = {
      ...item,
      senderAvatarUrl
    };

    return json(200, { ok: true, item: responseItem }, event);
  } catch (err: any) {
    return errorJson(
      500,
      "INTERNAL_SERVER_ERROR",
      err?.message || "Failed to send message",
      event
    );
  }
};