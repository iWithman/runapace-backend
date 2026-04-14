import { PutCommand, QueryCommand, UpdateCommand, BatchWriteCommand } from "@aws-sdk/lib-dynamodb";
import { randomUUID } from "crypto";
import {
  notifPk,
  notifSk,
  notifUnreadGsi1Pk,
  notifUnreadGsi1Sk
} from "../db/keys";
import { decodeCursor, encodeCursor, parseLimit } from "../lib/pagination";
import { ddb } from "../db/dynamo";
import { actorLabel } from "../lib/actorLabel";
import { BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { userPK } from "../db/keys";

const TABLE = process.env.NOTIFICATIONS_TABLE!;
const GSI1 = "GSI1";

export type NotificationType =
  | "CLUB_INVITE"
  | "JOIN_ACCEPTED"
  | "EVENT_RSVP"
  | "EVENT_CREATED"
  | "EVENT_UPDATED"
  | "EVENT_REMINDER"
  | "EVENT_CANCELED"
  | "EVENT_RESCHEDULED"
  | "NEW_POST"
  | "ANNOUNCEMENT"
  | "ROLE_CHANGED"
  | "NEW_MEMBER"
  | "LIKE"
  | "COMMENT"
  | "CLUB_CHAT_MESSAGE";

export type NotificationEntity =
  | { kind: "club"; id: string }
  | { kind: "event"; id: string }
  | { kind: "post"; id: string }
  | { kind: "invite"; id: string }
  | { kind: "member"; id: string }
  | { kind: "unknown"; id: string };

const PUSH_TYPES = new Set([
  "CLUB_INVITE",
  "EVENT_CREATED",
  "EVENT_UPDATED",
  "EVENT_REMINDER",
  "EVENT_CANCELED",
  "EVENT_RESCHEDULED",
  "ANNOUNCEMENT",
  "JOIN_ACCEPTED",
  "COMMENT",
  "CLUB_CHAT_MESSAGE"
] as const);

function shouldPush(type: string) {
  return PUSH_TYPES.has(type as any);
}


function isExpoPushToken(token: unknown): token is string {
  if (typeof token !== "string") return false;

  return /^Expo(nent)?PushToken\[[^\]]+\]$/.test(token);
}

async function getExpoTokensForUsers(userIds: string[]) {
  const ids = Array.from(new Set(userIds)).filter(Boolean);
  const out = new Map<string, string[]>();
  if (!ids.length) return out;

  for (let i = 0; i < ids.length; i += 100) {
    const slice = ids.slice(i, i + 100);

    const res = await ddb.send(
      new BatchGetCommand({
        RequestItems: {
          [process.env.USERS_TABLE!]: {
            Keys: slice.map((id) => ({ PK: userPK(id) })),
            ProjectionExpression: "PK, expoPushTokens"
          }
        }
      })
    );

    const items = (res.Responses?.[process.env.USERS_TABLE!] ?? []) as any[];

    for (const it of items) {
      const uid = String(it.PK).replace("USER#", "");

      const raw = (it as any).expoPushTokens;

      const arr: any[] = Array.isArray(raw)
        ? raw
        : raw instanceof Set
          ? Array.from(raw)
          : raw && typeof raw === "object" && typeof raw.values === "function"
            ? Array.from(raw.values())
            : [];

      const tokens = arr
        .map(String)
        .filter(Boolean)
        .filter((token) => {
          const ok = isExpoPushToken(token);
          if (!ok) {
            console.warn("Filtered invalid push token", { uid, token });
          }
          return ok;
        });

      console.log("Resolved push tokens", {
        uid,
        rawCount: arr.length,
        validCount: tokens.length,
        tokens
      });

      out.set(uid, Array.from(new Set(tokens)));
    }
  }

  return out;
}


export async function fanoutNotificationsAndMaybePush(items: any[]) {
  await fanoutNotifications(items);

  const toPush = items.filter(
    (n) => n?.push?.shouldSend === true && shouldPush(String(n.type))
  );

  if (!toPush.length) return;

  try {
    const userIds = Array.from(new Set(toPush.map((n) => String(n.userId)).filter(Boolean)));
    const tokenMap = await getExpoTokensForUsers(userIds);

    const pushMessages: { to: string; title?: string; body: string; data?: any; sound?: any }[] = [];

    for (const n of toPush) {
      const uid = String(n.userId);
      const tokens = tokenMap.get(uid) ?? [];
      if (!tokens.length) continue;

      for (const t of tokens) {
        pushMessages.push({
          to: t,
          title: n.title ?? "RunApace",
          body: n.message ?? "You have a notification",
          sound: "default",
          data: {
            type: n.type ?? null,
            route: n.route ?? null,
            clubId: n.clubId ?? null,
            entity: n.entity ?? null,
            metadata: n.metadata ?? null,
            notificationId: n.notificationId ?? null
          }
        });
      }
    }

    if (pushMessages.length) await sendExpoPush(pushMessages);
    
  } catch (e) {
    console.error("fanoutNotificationsAndMaybePush push failed:", e);
  }
}

type ExpoPushMessage = {
  to: string;
  title?: string;
  body: string;
  data?: Record<string, any>;
  sound?: "default";
};

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

export async function sendExpoPush(messages: ExpoPushMessage[]) {
  if (!messages.length) return;

  for (let i = 0; i < messages.length; i += 100) {
    const batch = messages.slice(i, i + 100);

    const res = await fetch(EXPO_PUSH_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(batch)
    });

    const json = await res.json().catch(() => null);

    if (!res.ok) {
      console.error("Expo push failed:", res.status, json);
      continue;
    }

    console.log("Sending Expo push batch", {
      count: batch.length,
      batch
    });

    const failures = (json?.data as any[])?.filter((t) => t?.status === "error") ?? [];

    console.error("Expo push failed:", res.status, json);
console.error("Expo push ticket failures:", failures);
    if (failures.length) console.error("Expo push ticket failures:", failures);
  }
}

export async function createNotificationAndMaybePush(item: any) {
  await createNotification(item);

  const wantsPush = item?.push?.shouldSend === true;
  if (!wantsPush) return;

  if (!shouldPush(String(item.type))) return;

  try {
    const tokenMap = await getExpoTokensForUsers([String(item.userId)]);
    const tokens = tokenMap.get(String(item.userId)) ?? [];
    if (!tokens.length) return;

    const messages = tokens.map((t) => ({
      to: t,
      title: item.title ?? "RunApace",
      body: item.message ?? "You have a notification",
      sound: "default" as const,
      data: {
        type: item.type ?? null,
        route: item.route ?? null,
        clubId: item.clubId ?? null,
        entity: item.entity ?? null,
        metadata: item.metadata ?? null,
        notificationId: item.notificationId ?? null
      }
    }));

    console.log("createNotificationAndMaybePush token lookup", {
      userId: String(item.userId),
      tokenCount: tokens.length,
      tokens
    });

    await sendExpoPush(messages);
  } catch (e) {
    console.error("createNotificationAndMaybePush push failed:", e);
  }
}




 
export type CreateNotificationInput = {
  userId: string;

  actorUserId?: string | null;
  actor?: {
    displayName?: string | null;
    email?: string | null;
  };

  type: NotificationType;
  title: string;
  message: string;

  clubId?: string | null;
  entity?: NotificationEntity | null;
  route?: string | null;
  metadata?: Record<string, any> | null;

  channel?: "in_app" | "push";
  push?: {
    shouldSend?: boolean;
    status?: "not_sent" | "sent" | "failed";
    sentAt?: string | null;
    provider?: string | null;
    error?: string | null;
  };

  ttl?: number;
};

function normalizeNotificationUserId(value: unknown): string {
  if (typeof value === "string") {
    return value.startsWith("USER#") ? value.slice(5) : value;
  }

  if (typeof value === "number") {
    return String(value);
  }

  if (value && typeof value === "object") {
    const maybe = value as any;

    if (typeof maybe.userId === "string") {
      return maybe.userId.startsWith("USER#")
        ? maybe.userId.slice(5)
        : maybe.userId;
    }

    if (typeof maybe.id === "string") {
      return maybe.id.startsWith("USER#")
        ? maybe.id.slice(5)
        : maybe.id;
    }

    if (typeof maybe.PK === "string" && maybe.PK.startsWith("USER#")) {
      return maybe.PK.slice(5);
    }
  }

  throw new Error(`Invalid notification userId: ${JSON.stringify(value)}`);
}

export function buildNotification(input: CreateNotificationInput) {
  const notificationId = `n_${randomUUID()}`;
  const createdAt = new Date().toISOString();

  console.log("[notifications] buildNotification input.userId", {
    raw: input.userId,
    type: typeof input.userId,
  });

  const userId = normalizeNotificationUserId(input.userId);


  const item: any = {
    PK: notifPk(userId),
    SK: notifSk(createdAt, notificationId),

    entityType: "Notification",

    notificationId,
    userId,

    actorUserId: input.actorUserId ?? null,
    actor: {
      displayName: input.actor?.displayName ?? null,
      email: input.actor?.email ?? null,
    },

    type: input.type,
    title: input.title,
    message: input.message,

    isRead: false,
    createdAt,
    readAt: null,

    clubId: input.clubId ?? null,
    entity: input.entity ?? null,
    route: input.route ?? null,
    metadata: input.metadata ?? null,

    channel: input.channel ?? "in_app",
    push: {
      shouldSend: input.push?.shouldSend ?? false,
      status: input.push?.status ?? "not_sent",
      sentAt: input.push?.sentAt ?? null,
      provider: input.push?.provider ?? null,
      error: input.push?.error ?? null
    },

    GSI1PK: notifUnreadGsi1Pk(userId),
    GSI1SK: notifUnreadGsi1Sk(createdAt, notificationId)
  };

  if (input.ttl && input.ttl > 0) item.ttl = input.ttl;

  return item;
}

export async function createNotification(item: any) {
  await ddb.send(
    new PutCommand({
      TableName: TABLE,
      Item: item,
      ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)",
    })
  );
  return item;
}

export async function listMyNotifications(params: {
  userId: string;
  limitRaw?: any;
  cursor?: string | null;
}) {
  const limit = parseLimit(params.limitRaw, 20, 50);

  const resp = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :pfx)",
      ExpressionAttributeValues: {
        ":pk": notifPk(params.userId),
        ":pfx": "NOTIF#"
      },
      ScanIndexForward: false,
      Limit: limit,
      ExclusiveStartKey: decodeCursor(params.cursor ?? undefined)
    })
  );

  const items = (resp.Items ?? []).map((it: any) => ({
    notificationId: it.notificationId,
    type: it.type,
    title: it.title,
    message: it.message,
    isRead: !!it.isRead,
    createdAt: it.createdAt,
    route: it.route ?? null,
    clubId: it.clubId ?? null,
    entity: it.entity ?? null,
    actor: it.actor ?? null
  }));

  return { items, nextCursor: encodeCursor(resp.LastEvaluatedKey) };
}

export async function markNotificationRead(params: {
  userId: string;
  notificationId: string;
  createdAt: string;
}) {
  const PK = notifPk(params.userId);
  const SK = notifSk(params.createdAt, params.notificationId);
  const now = new Date().toISOString();

  await ddb.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK, SK },
      UpdateExpression: "SET isRead = :t, readAt = :now REMOVE GSI1PK, GSI1SK",
      ExpressionAttributeValues: {
        ":t": true,
        ":now": now
      },
      ConditionExpression: "attribute_exists(PK) AND attribute_exists(SK)"
    })
  );
}

export async function unreadCount(userId: string) {
  console.log('unread count user id', userId);
  const resp = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: GSI1,
      KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :u)",
      ExpressionAttributeValues: {
        ":pk": notifUnreadGsi1Pk(userId),
        ":u": "UNREAD#",
      },
      Select: "COUNT"
    })
  );
  console.log({
    unreadResponse: resp
  });

  return resp.Count ?? 0;
}

// V1: read-all with a safety cap + concurrency limit
async function pLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  const q = [...items];
  const workers = Array.from({ length: limit }).map(async () => {
    while (q.length) {
      const item = q.shift();
      if (!item) return;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

export async function markAllRead(userId: string, cap = 200) {
  const now = new Date().toISOString();

  const unreadResp = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: GSI1,
      KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :u)",
      ExpressionAttributeValues: {
        ":pk": notifUnreadGsi1Pk(userId),
        ":u": "UNREAD#",
      },
      ScanIndexForward: false,
      Limit: cap
    })
  );

  const unread = unreadResp.Items ?? [];

  await pLimit(unread, 15, async (it: any) => {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { PK: it.PK, SK: it.SK },
        UpdateExpression: "SET isRead = :t, readAt = :now REMOVE GSI1PK, GSI1SK",
        ExpressionAttributeValues: {
          ":t": true,
          ":now": now
        }
      })
    );
  });

  return unread.length;
}

function chunk<T>(arr: T[], size: number) {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export async function fanoutNotifications(items: any[]) {
  const batches = chunk(items, 25);

  for (const batch of batches) {
    let requestItems: any = {
      [TABLE]: batch.map((Item) => ({ PutRequest: { Item } })),
    };

    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await ddb.send(new BatchWriteCommand({ RequestItems: requestItems }));
      const unprocessed = res.UnprocessedItems?.[TABLE] ?? [];
      if (!unprocessed.length) break;

      requestItems = { [TABLE]: unprocessed };
      await new Promise((r) => setTimeout(r, 60 * (attempt + 1)));
    }
  }
}



export async function notifyClubAdminsOnRsvp({
  clubId,
  eventId,
  actorUserId,
  actor,
  eventName,
  adminUserIds
}: {
  clubId: string;
  eventId: string;
  actorUserId: string;
  actor: { displayName?: string | null; email?: string | null };
  eventName: string;
  adminUserIds: string[];
}) {
  const recipients = Array.from(new Set(adminUserIds)).filter((id) => id !== actorUserId);

  const label = actorLabel(actor);

  const items = recipients.map((userId) =>
    buildNotification({
      userId,
      actorUserId,
      actor,
      type: "EVENT_RSVP",
      title: "New RSVP",
      message: `${label} RSVP’d to ${eventName}`,
      clubId,
      entity: { kind: "event", id: eventId },
      route: `/clubs/${clubId}/events/${eventId}`,
      metadata: { clubId, eventId, action: "rsvp" }
    })
  );

  if (items.length) await fanoutNotifications(items);
}

export async function notifyClubMembers({
  clubId,
  recipients,
  actorUserId,
  actor,
  type,
  title,
  message,
  route,
  entity,
  metadata
}: {
  clubId: string;
  recipients: string[];
  actorUserId: string;
  actor: { displayName?: string | null; email?: string | null };
  type: NotificationType;
  title: string;
  message: string;
  route: string;
  entity?: any;
  metadata?: Record<string, any>;
}) {
  const unique = Array.from(new Set(recipients)).filter(
    (id) => id && id !== actorUserId
  );

  const pushTargets = unique.filter((id) => id !== actorUserId);

  console.log("notifyClubMembers", {
    type,
    recipients: recipients.length,
    unique: unique.length,
    pushTargets: pushTargets.length,
    actorUserId
  });


  const items = unique.map((userId) =>
    buildNotification({
      userId,
      actorUserId,
      actor,
      type,
      title,
      message,
      clubId,
      entity: entity ?? { kind: "club", id: clubId },
      route,
      metadata: metadata ?? { clubId },
      push: shouldPush(type) ? { shouldSend: true } : { shouldSend: false }
    })
  );

  if (!items.length) return;

  // Always store in-app
  await fanoutNotifications(items);

  // Push only allowed types
  if (!shouldPush(type)) return;

  try {
    const tokenMap = await getExpoTokensForUsers(pushTargets);

    const pushMessages: { to: string; title?: string; body: string; data?: any; sound?: "default" }[] = [];

    for (const userId of pushTargets) {
      const tokens = tokenMap.get(userId) ?? [];
      for (const t of tokens) {
        pushMessages.push({
          to: t,
          title,
          body: message,
          sound: "default",
          data: {
            type,
            route,
            clubId,
            entity: entity ?? null,
            metadata: metadata ?? null
          }
        });
      }
    }

    await sendExpoPush(pushMessages);
  } catch (e) {
    console.error("Push send failed:", e);
  }
}

export async function notifyClubChatMembers({
  clubId,
  recipients,
  actorUserId,
  actor,
  clubName,
  messageId,
  messagePreview,
}: {
  clubId: string;
  recipients: string[];
  actorUserId: string;
  actor: { displayName?: string | null; email?: string | null };
  clubName: string;
  messageId: string;
  messagePreview: string;
}) {
  const sender = actor.displayName || actor.email || "Someone";

  return notifyClubMembers({
    clubId,
    recipients,
    actorUserId,
    actor,
    type: "CLUB_CHAT_MESSAGE",
    title: `New message in ${clubName}`,
    message: `${sender}: ${messagePreview}`,
    route: `/clubs/${clubId}/chat`,
    entity: { kind: "club", id: clubId },
    metadata: {
      clubId,
      kind: "club_chat",
      messageId,
    },
  });
}

export async function markClubChatRead(userId: string, clubId: string, cap = 200) {
  const now = new Date().toISOString();

  const unreadResp = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: GSI1,
      KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :u)",
      ExpressionAttributeValues: {
        ":pk": notifUnreadGsi1Pk(userId),
        ":u": "UNREAD#",
      },
      ScanIndexForward: false,
      Limit: cap,
    })
  );

  const unread = (unreadResp.Items ?? []).filter(
    (it: any) => it.type === "CLUB_CHAT_MESSAGE" && it.clubId === clubId
  );

  for (const it of unread) {
    await ddb.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { PK: it.PK, SK: it.SK },
        UpdateExpression: "SET isRead = :t, readAt = :now REMOVE GSI1PK, GSI1SK",
        ExpressionAttributeValues: {
          ":t": true,
          ":now": now,
        },
      })
    );
  }

  return unread.length;
}

export async function unreadChatCountForClub(userId: string, clubId: string) {
  const resp = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: GSI1,
      KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :u)",
      ExpressionAttributeValues: {
        ":pk": notifUnreadGsi1Pk(userId),
        ":u": "UNREAD#",
      },
    })
  );

  const items = resp.Items ?? [];
  return items.filter(
    (it: any) => it.type === "CLUB_CHAT_MESSAGE" && it.clubId === clubId
  ).length;
}