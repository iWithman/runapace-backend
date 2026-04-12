import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { nanoid } from "nanoid";
import { ddb } from "@runapace/shared/db/dynamo";
import { badRequest, json, unauthorized } from "@runapace/shared/middleware/http";
import { getUserId } from "@runapace/shared/lib/auth";
import { nowISO } from "@runapace/shared/utils/now";

const TABLE = process.env.FEEDBACK_TABLE!;
const allowedCategories = new Set(["bug", "feature", "general"]);

function parseBody(event: any) {
  if (!event?.body) return {};

  if (typeof event.body === "object") return event.body;

  if (typeof event.body !== "string") {
    throw new Error("Body is not string/object");
  }

  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, "base64").toString("utf8")
    : event.body;

  return JSON.parse(raw);
}

export async function handler(event: any) {
  const userId = getUserId(event);
  if (!userId) return unauthorized("Unauthorized", event);

  let body: any = {};
  try {
    body = parseBody(event);
  } catch (e: any) {
    console.log("[feedback/create] Invalid body", {
      requestId: event?.requestContext?.requestId,
      bodyType: typeof event?.body,
      isBase64Encoded: !!event?.isBase64Encoded,
      bodyPreview:
        typeof event?.body === "string" ? event.body.slice(0, 200) : event?.body,
      error: e?.message,
    });
    return badRequest("Invalid JSON body", event);
  }

  const category = String(body.category ?? "").toLowerCase();
  const message = String(body.message ?? "");
  const route = body.route != null ? String(body.route) : undefined;
  const metadata = body.metadata != null ? body.metadata : undefined;

  if (!allowedCategories.has(category)) {
    return badRequest("Invalid category. Use: bug, feature, general", event);
  }

  if (message.trim().length < 5) {
    return badRequest("Message too short (min 5 characters)", event);
  }
  if (message.length > 2000) {
    return badRequest("Message too long (max 2000 characters)", event);
  }
  if (route && route.length > 200) {
    return badRequest("Route too long (max 200 characters)", event);
  }

  const feedbackId = nanoid();
  const createdAt = nowISO();
  const status = "new";

  const item = {
    PK: "FEEDBACK",
    SK: `TS#${createdAt}#ID#${feedbackId}`,

    // GSI1 (by user)
    GSI1PK: `USER#${userId}`,
    GSI1SK: `TS#${createdAt}#ID#${feedbackId}`,

    // GSI2 (by status queue)
    GSI2PK: `STATUS#${status}`,
    GSI2SK: `TS#${createdAt}#ID#${feedbackId}`,

    // GSI3 (get by feedbackId)
    GSI3PK: `FEEDBACKID#${feedbackId}`,
    GSI3SK: `TS#${createdAt}`,

    feedbackId,
    userId,
    category,
    message,
    route,
    createdAt,
    status,
    metadata,
  };

  await ddb.send(
    new PutCommand({
      TableName: TABLE,
      Item: item,
      ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)",
    })
  );

  return json(201, { feedbackId }, event);
}
