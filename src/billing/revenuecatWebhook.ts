import crypto from "crypto";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { errorJson, json } from "../middleware/http";
import { userPK } from "../db/keys";
import { nowISO } from "../utils/now";

function rawBodyFromEvent(event: any) {
  const bodyStr = typeof event?.body === "string" ? event.body : JSON.stringify(event?.body ?? {});
  if (event?.isBase64Encoded) {
    return Buffer.from(bodyStr, "base64").toString("utf8");
  }
  return bodyStr;
}

function getHeader(event: any, name: string) {
  const h = event?.headers ?? {};
  const lower = name.toLowerCase();
  return h[name] ?? h[lower] ?? h[Object.keys(h).find(k => k.toLowerCase() === lower) as any];
}

function verifySignature(rawBody: string, secret: string, signature: string) {
  const computed = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");

  const a = Buffer.from(computed, "utf8");
  const b = Buffer.from(String(signature).trim(), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

type OwnerPlan = "free" | "pro";

function pickPlan(payload: any): OwnerPlan {
  // Entitlement id we expect in RevenueCat
  const entitlements =
    payload?.subscriber?.entitlements ??
    payload?.event?.subscriber?.entitlements ??
    {};

  const pro = entitlements?.pro ?? entitlements?.PRO ?? null;
  return pro ? "pro" : "free";
}

function getAppUserId(payload: any): string {
  return (
    payload?.event?.app_user_id ??
    payload?.app_user_id ??
    payload?.subscriber?.original_app_user_id ??
    payload?.event?.subscriber?.original_app_user_id ??
    ""
  );
}

export const handler = async (event: any) => {
  try {
    const secret = process.env.REVENUECAT_WEBHOOK_SECRET || "";
    if (!secret) return errorJson(500, "INTERNAL_ERROR", "Webhook secret missing", event);

    const raw = rawBodyFromEvent(event);
    const sig = getHeader(event, "X-RevenueCat-Signature");
    if (!sig) return errorJson(401, "UNAUTHORIZED", "Missing signature header", event);

    if (!verifySignature(raw, secret, sig)) {
      return errorJson(401, "UNAUTHORIZED", "Invalid webhook signature", event);
    }

    const payload = JSON.parse(raw);
    const userId = getAppUserId(payload);
    if (!userId) return errorJson(400, "BAD_REQUEST", "Missing app_user_id", event);

    const ownerPlan = pickPlan(payload);
    const updatedAt = nowISO();

    const debug = {
      type: payload?.event?.type ?? payload?.event?.event_type ?? null,
      productId: payload?.event?.product_id ?? null,
      entitlements: Object.keys(
        payload?.subscriber?.entitlements ??
          payload?.event?.subscriber?.entitlements ??
          {}
      ),
      receivedAt: updatedAt
    };

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(userId) },
        UpdateExpression: "SET #op = :op, #opu = :opu, #rc = :rc",
        ExpressionAttributeNames: {
          "#op": "ownerPlan",
          "#opu": "ownerPlanUpdatedAt",
          "#rc": "revenueCat"
        },
        ExpressionAttributeValues: {
          ":op": ownerPlan,
          ":opu": updatedAt,
          ":rc": debug
        },
        ConditionExpression: "attribute_exists(PK)"
      })
    );

    return json(200, { ok: true }, event);
  } catch (err) {
    console.error("revenuecatWebhook error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Webhook failed", event);
  }
};
