import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  ApiGatewayManagementApiClient,
  PostToConnectionCommand,
} from "@aws-sdk/client-apigatewaymanagementapi";
import { nanoid } from "nanoid";
import { ddb } from "@runapace/shared/db/dynamo";
import {
  clubChatMessageSK,
  clubChatPK,
  userPK,
} from "@runapace/shared/db/keys";
import { requireClubMember } from "@runapace/shared/middleware/requireClubMember";
import { signPublicMediaUrl } from "@runapace/shared/services/publicMediaService";

function connectionPK(connectionId: string) {
  return `CONN#${connectionId}`;
}

function connectionSK() {
  return "META";
}

function clubConnPK(clubId: string) {
  return `CHATCONN#CLUB#${clubId}`;
}

function normalizeText(value: unknown) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function wsClient(event: any) {
  const domain = event?.requestContext?.domainName;
  const stage = event?.requestContext?.stage;

  if (!domain) {
    throw new Error("Missing requestContext.domainName");
  }

  const endpoint = domain.includes(".execute-api.")
    ? `https://${domain}/${stage}`
    : `https://${domain}`;

  console.log("[ws-send] management endpoint", endpoint);

  return new ApiGatewayManagementApiClient({
    endpoint,
  });
}

async function getSenderProfile(userId: string) {
  try {
    if (!process.env.USERS_TABLE) return undefined;

    const res = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE,
        Key: { PK: userPK(userId) },
      })
    );

    return res.Item as any | undefined;
  } catch (err) {
    console.error("[ws-send] getSenderProfile failed", err);
    return undefined;
  }
}

export const handler = async (event: any) => {
  try {
    console.log("[ws-send] requestContext", event?.requestContext);
    console.log("[ws-send] raw body", event?.body);

    const connectionId = event?.requestContext?.connectionId;
    if (!connectionId) {
      return { statusCode: 400, body: "Missing connectionId" };
    }

    const connRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CHAT_CONNECTIONS_TABLE!,
        Key: {
          PK: connectionPK(connectionId),
          SK: connectionSK(),
        },
      })
    );

    const connItem = connRes.Item as any | undefined;
    const userId = connItem?.userId;

    if (!userId) {
      return { statusCode: 401, body: "Unauthorized connection" };
    }

    const body = JSON.parse(event?.body || "{}");
    const clubId = body?.clubId;
    const text = normalizeText(body?.text);

    console.log("[ws-send] parsed payload", { connectionId, userId, clubId, text });

    if (!clubId) return { statusCode: 400, body: "Missing clubId" };
    if (!text) return { statusCode: 400, body: "Message text is required" };
    if (text.length > 1000) return { statusCode: 400, body: "Message too long" };

    const bucket = process.env.UPLOAD_BUCKET;
    if (!bucket) return { statusCode: 500, body: "Missing UPLOAD_BUCKET" };

    const memberCheck = await requireClubMember(clubId, userId, event);
    if ((memberCheck as any)?.statusCode) {
      return { statusCode: 403, body: "Members only" };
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
      senderAvatarUrl,
      text,
      type: "text",
      createdAt,
      updatedAt: createdAt,
    };

    await ddb.send(
      new PutCommand({
        TableName: process.env.CLUB_CHAT_TABLE_NAME!,
        Item: item,
      })
    );

    console.log("[ws-send] saved message", { clubId, messageId });

    const conns = await ddb.send(
      new QueryCommand({
        TableName: process.env.CHAT_CONNECTIONS_TABLE!,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: {
          ":pk": clubConnPK(clubId),
        },
      })
    );

    console.log("[ws-send] connections found", conns.Items?.length || 0);

    const client = wsClient(event);

    for (const conn of conns.Items || []) {
      try {
        console.log("[ws-send] posting to connection", conn.connectionId);

        await client.send(
          new PostToConnectionCommand({
            ConnectionId: conn.connectionId,
            Data: Buffer.from(
              JSON.stringify({
                type: "clubMessageCreated",
                clubId,
                item,
              })
            ),
          })
        );
      } catch (err: any) {
        const statusCode = err?.$metadata?.httpStatusCode;

        console.error("[ws-send] postToConnection failed", {
          connectionId: conn.connectionId,
          statusCode,
          message: err?.message,
        });

        if (statusCode === 410) {
          await ddb.send(
            new DeleteCommand({
              TableName: process.env.CHAT_CONNECTIONS_TABLE!,
              Key: {
                PK: clubConnPK(clubId),
                SK: conn.SK,
              },
            })
          );
        }
      }
    }

    return { statusCode: 200, body: "Sent." };
  } catch (err: any) {
    console.error("[ws-send] fatal error", err);
    return { statusCode: 500, body: err?.message || "Failed to send" };
  }
};