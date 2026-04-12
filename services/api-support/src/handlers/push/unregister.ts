import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { ddb } from "@runapace/shared/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { validateBody } from "@runapace/shared/middleware/validate";
import { json, errorJson } from "@runapace/shared/middleware/http";
import { userPK } from "@runapace/shared/db/keys";

const schema = z.object({
  token: z.string().min(10),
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

    const existing: string[] = Array.isArray((me.Item as any)?.expoPushTokens)
      ? ((me.Item as any).expoPushTokens as any[]).map(String)
      : [];

    const next = existing.filter((t) => t !== token);

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) },
        UpdateExpression: "SET expoPushTokens = :next, pushUpdatedAt = :now",
        ExpressionAttributeValues: {
          ":next": next,
          ":now": now
        }
      })
    );

    return json(200, { ok: true }, event);
  } catch (err: any) {
    console.error("push unregister error:", err?.name, err?.message, err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to unregister push token", event);
  }
};
