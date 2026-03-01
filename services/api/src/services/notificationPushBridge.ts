import { BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { userPK } from "../db/keys";
import { createNotification } from "./notificationService"; 
import { sendExpoPush } from "./pushDelivery";              

const PUSH_TYPES = new Set([
  "CLUB_INVITE",
  "EVENT_UPDATED",
  "EVENT_REMINDER",
  "ANNOUNCEMENT",
  "JOIN_ACCEPTED"
]);

function isExpoToken(t: any) {
  return typeof t === "string" && t.startsWith("ExponentPushToken[");
}

export async function createNotificationAndMaybePush(notif: any) {
  await createNotification(notif);

  const type = String(notif?.type ?? "");
  if (!PUSH_TYPES.has(type)) return;

  if (notif?.push?.shouldSend !== true) return;

  const userId = String(notif.userId ?? "");
  if (!userId) return;

  const res = await ddb.send(
    new BatchGetCommand({
      RequestItems: {
        [process.env.USERS_TABLE!]: {
          Keys: [{ PK: userPK(userId) }],
          ProjectionExpression: "PK, expoPushTokens"
        }
      }
    })
  );

  const user = (res.Responses?.[process.env.USERS_TABLE!] ?? [])[0] as any;
  const tokens = (Array.isArray(user?.expoPushTokens) ? user.expoPushTokens : [])
    .filter(isExpoToken)
    .map(String);

  if (!tokens.length) return;

  await sendExpoPush(
    tokens.map((to: string) => ({
      to,
      title: notif.title ?? "RunApace",
      body: notif.message ?? "You have a notification",
      sound: "default",
      data: {
        type,
        route: notif.route ?? null,
        clubId: notif.clubId ?? null,
        entity: notif.entity ?? null,
        notificationId: notif.notificationId ?? null
      }
    }))
  );
}
