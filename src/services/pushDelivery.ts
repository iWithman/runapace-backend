import { BatchGetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { userPK } from "../db/keys";

type ExpoPushMessage = {
  to: string;           
  title?: string;
  body: string;
  data?: Record<string, any>;
  sound?: "default" | null;
};

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";

function chunk<T>(arr: T[], size: number) {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export async function sendExpoPush(messages: ExpoPushMessage[]) {
  if (!messages.length) return;

  const batches = chunk(messages, 100);

  for (const batch of batches) {
    const res = await fetch(EXPO_PUSH_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(batch),
    });

    const json = await res.json().catch(() => null);

    if (!res.ok) {
      console.error("Expo push failed:", res.status, json);
      continue;
    }

    const failures = (json?.data as any[] | undefined)?.filter((t) => t?.status === "error") ?? [];
    if (failures.length) console.error("Expo push ticket failures:", failures);
  }
}

export function isExpoPushToken(token: string) {
  return typeof token === "string" && token.startsWith("ExponentPushToken[");
}


export async function getExpoTokensForUsers(userIds: string[]) {
  const ids = Array.from(new Set(userIds)).filter(Boolean);
  const out = new Map<string, string[]>();
  if (!ids.length) return out;

  for (const slice of chunk(ids, 100)) {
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
      const raw = Array.isArray(it.expoPushTokens) ? it.expoPushTokens : [];
      const tokens = raw.map(String).filter(Boolean).filter(isExpoPushToken);
      out.set(uid, Array.from(new Set(tokens)));
    }
  }

  return out;
}

export async function removeExpoTokenFromUser(userId: string, token: string) {
  // simple approach: store tokens as LIST and occasionally rebuild
  // for now, we skip automatic removal to keep V2 minimal.
  return;
}
