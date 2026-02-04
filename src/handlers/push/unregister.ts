import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { validateBody } from "../../middleware/validate";
import { json, errorJson } from "../../middleware/http";
import { userPK } from "../../db/keys";

const schema = z.object({
  token: z.string().min(10)
});

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const body = await validateBody(event, schema);
    if ((body as any).statusCode) return body;

    const token = String(body.token).trim();

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(authed.userId) },
        UpdateExpression: "DELETE expoPushTokens :t",
        ExpressionAttributeValues: {
          ":t": new Set([token])
        }
      })
    );

    return json(200, { ok: true }, event);
  } catch (err) {
    console.error("push unregister error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to unregister push token", event);
  }
};
