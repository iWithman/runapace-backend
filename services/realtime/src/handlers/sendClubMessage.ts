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
  clubMembersPK,
  userPK,
  clubPK
} from "@runapace/shared/db/keys";
import { requireClubMember } from "@runapace/shared/middleware/requireClubMember";
import { signPublicMediaUrl } from "@runapace/shared/services/publicMediaService";
import { notifyClubChatMembers } from "@runapace/shared/services/notificationService";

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

async function getClubSummary(clubId: string) {
  try {
    if (!process.env.CLUBS_TABLE) {
      console.warn("[ws-send] Missing CLUBS_TABLE");
      return undefined;
    }

    const res = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE,
        Key: { PK: clubPK(clubId) },
      })
    );

    console.log("[ws-send] club summary", {
      clubId,
      found: !!res.Item,
      name: res.Item?.name,
      clubName: res.Item?.clubName,
      title: res.Item?.title,
    });

    return res.Item as any | undefined;
  } catch (err) {
    console.error("[ws-send] getClubSummary failed", err);
    return undefined;
  }
}

async function getClubChatNotificationUserIds(clubId: string, senderUserId: string) {
  try {
    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUB_MEMBERS_TABLE!,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: {
          ":pk": clubMembersPK(clubId),
        },
      })
    );

    return (res.Items ?? [])
      .filter(
        (it: any) =>
          !!it?.chatJoinedAt &&
          it?.chatNotificationsEnabled !== false
      )
      .map((it: any) => {
        // ✅ FIX: extract userId from SK
        const sk = String(it?.SK || "");
        return sk.startsWith("USER#") ? sk.replace("USER#", "") : "";
      })
      .filter((id: string) => !!id && id !== senderUserId);
  } catch (err) {
    console.error("[chat] getClubChatNotificationUserIds failed", err);
    return [];
  }
}

export const handler = async (event: any) => {
  try {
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

    const [sender, club] = await Promise.all([
      getSenderProfile(userId),
      getClubSummary(clubId),
    ]);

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
      updatedAt: createdAt,
    };

    await ddb.send(
      new PutCommand({
        TableName: process.env.CLUB_CHAT_TABLE_NAME!,
        Item: item,
        ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)",
      })
    );

    const conns = await ddb.send(
      new QueryCommand({
        TableName: process.env.CHAT_CONNECTIONS_TABLE!,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: {
          ":pk": clubConnPK(clubId),
        },
      })
    );

    const client = wsClient(event);

    const liveItem = {
      ...item,
      senderAvatarUrl,
    };

    for (const conn of conns.Items || []) {
      try {
        await client.send(
          new PostToConnectionCommand({
            ConnectionId: conn.connectionId,
            Data: Buffer.from(
              JSON.stringify({
                type: "clubMessageCreated",
                clubId,
                item: liveItem,
              })
            ),
          })
        );
      } catch (err: any) {
        const statusCode = err?.$metadata?.httpStatusCode;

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

    try {
      const recipients = await getClubChatNotificationUserIds(clubId, userId);

      await notifyClubChatMembers({
        clubId,
        recipients,
        actorUserId: userId,
        actor: {
          displayName: senderName,
          email: sender?.email ?? null,
        },
        clubName: String(club?.name ?? "Club"),
        messageId,
        messagePreview: text.length > 90 ? `${text.slice(0, 90)}…` : text,
      });
    } catch (notifyErr) {
      console.error("[ws-send] chat notification fanout failed", notifyErr);
    }

    return { statusCode: 200, body: "Sent." };
  } catch (err: any) {
    console.error("[ws-send] fatal error", err);
    return { statusCode: 500, body: err?.message || "Failed to send" };
  }
};