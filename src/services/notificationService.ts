import { PutCommand, QueryCommand, UpdateCommand, BatchWriteCommand } from "@aws-sdk/lib-dynamodb";
import { randomUUID } from "crypto";
import {
  notifPk,
  notifSk,
  notifUnreadGsi1Pk,
  notifUnreadGsi1Sk
} from "../db/notificationKeys";
import { decodeCursor, encodeCursor, parseLimit } from "../utils/cursor";
import { ddb } from "../db/dynamo";
import { actorLabel } from "../lib/actorLabel";

const TABLE = process.env.NOTIFICATIONS_TABLE!;
const GSI1 = "GSI1";

export type NotificationType =
  | "CLUB_INVITE"
  | "JOIN_ACCEPTED"
  | "EVENT_RSVP"
  | "EVENT_CREATED"
  | "EVENT_UPDATED"
  | "EVENT_REMINDER"
  | "NEW_POST"
  | "ANNOUNCEMENT"
  | "ROLE_CHANGED"
  | "NEW_MEMBER"
  | "LIKE"
  | "COMMENT";

export type NotificationEntity =
  | { kind: "club"; id: string }
  | { kind: "event"; id: string }
  | { kind: "post"; id: string }
  | { kind: "invite"; id: string }
  | { kind: "member"; id: string }
  | { kind: "unknown"; id: string };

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

export function buildNotification(input: CreateNotificationInput) {
  const notificationId = `n_${randomUUID()}`;
  const createdAt = new Date().toISOString();

  const cleanUserId = (id: string) => (id.startsWith("USER#") ? id.slice(5) : id);
  const userId = cleanUserId(input.userId);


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
  const unique = Array.from(new Set(recipients)).filter((id) => id !== actorUserId);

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
      metadata: metadata ?? { clubId }
    })
  );

  if (items.length) await fanoutNotifications(items);
}
