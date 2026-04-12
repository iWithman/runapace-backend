import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { ddb } from "@runapace/shared/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { validateBody } from "@runapace/shared/middleware/validate";
import { json, errorJson } from "@runapace/shared/middleware/http";
import { userPK } from "@runapace/shared/db/keys";

const schema = z.object({
  token: z.string().min(10),
  deviceId: z.string().optional(),
  platform: z.enum(["ios", "android"]).optional()
});

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const body = await validateBody(event, schema);
    if ((body as any).statusCode) return body;

    const token = String(body.token).trim();
    const now = new Date().toISOString();

    const me = await ddb.send(
      new GetCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) },
        ProjectionExpression: "expoPushTokens"
      })
    );

    const raw = (me.Item as any)?.expoPushTokens;

    const existing: string[] = Array.isArray(raw)
      ? raw.map(String)
      : raw instanceof Set
        ? Array.from(raw).map(String)
        : raw && typeof raw === "object" && typeof raw.values === "function"
          ? Array.from(raw.values()).map(String)
          : [];

    if (existing.includes(token)) {
      console.log("push already registered", {
        userId: authed.userId,
        token
      });

      return json(200, { ok: true, alreadyRegistered: true }, event);
    }

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) },
        UpdateExpression:
          "SET expoPushTokens = list_append(if_not_exists(expoPushTokens, :empty), :t), pushUpdatedAt = :now",
        ExpressionAttributeValues: {
          ":empty": [],
          ":t": [token],
          ":now": now
        }
      })
    );

    return json(200, { ok: true }, event);
  } catch (err: any) {
    console.error("push register error:", err?.name, err?.message, err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to register push token", event);
  }
};
