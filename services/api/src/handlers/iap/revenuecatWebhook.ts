import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { userPK } from "../../../../shared/src/db/keys";
import { json, errorJson, unauthorized } from "../../../../src/middleware/http";
import { nowISO } from "../../../../src/utils/now";

function parseBody(event: any) {
  const raw = event?.body;
  if (!raw) return null;
  try {
    return typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

function derivePlan(payload: any): { plan: "free" | "pro"; expiresAt: string | null } {
  const ev = payload?.event ?? payload ?? {};
  const entitlementIds: string[] = Array.isArray(ev?.entitlement_ids) ? ev.entitlement_ids : [];

  const hasPro = entitlementIds.includes("pro");

  const expMs = ev?.expiration_at_ms;
  const expiresAt = typeof expMs === "number" ? new Date(expMs).toISOString() : null;

  // If ever get EXPIRATION events, they should not be Pro.
  const type = String(ev?.type ?? "");
  if (type === "EXPIRATION") return { plan: "free", expiresAt: null };

  return { plan: hasPro ? "pro" : "free", expiresAt: hasPro ? expiresAt : null };
}

export const handler = async (event: any) => {
  try {
    const secret = process.env.REVENUECAT_WEBHOOK_SECRET;
    const auth = event?.headers?.authorization || event?.headers?.Authorization;

    if (!secret || auth !== `Bearer ${secret}`) {
      return unauthorized("Invalid webhook auth", event);
    }

    const body = parseBody(event);
    if (!body) return errorJson(400, "BAD_REQUEST", "Invalid JSON", event);

    // RevenueCat sends { event: { app_user_id, ... } } (common)
    // Support either {event: {...}} or a flattened payload.
    const ev = body?.event ?? body;
    const appUserId = String(ev?.app_user_id ?? "");
    if (!appUserId) return errorJson(400, "BAD_REQUEST", "Missing app_user_id", event);

    const { plan, expiresAt } = derivePlan(body);

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(appUserId) },
        UpdateExpression: [
          "SET #ownerPlan = :plan",
          "#ownerPlanExpiresAt = :exp",
          "#iapProvider = :prov",
          "#rcAppUserId = :rcid",
          "#rcLastEventAt = :ts",
          "#rcLastEventType = :etype",
          "#rcLastProductId = :pid"
        ].join(", "),
        ExpressionAttributeNames: {
          "#ownerPlan": "ownerPlan",
          "#ownerPlanExpiresAt": "ownerPlanExpiresAt",
          "#iapProvider": "iapProvider",
          "#rcAppUserId": "rcAppUserId",
          "#rcLastEventAt": "rcLastEventAt",
          "#rcLastEventType": "rcLastEventType",
          "#rcLastProductId": "rcLastProductId"
        },
        ExpressionAttributeValues: {
          ":plan": plan,
          ":exp": expiresAt,
          ":prov": "revenuecat",
          ":rcid": appUserId,
          ":ts": nowISO(),
          ":etype": String(ev?.type ?? "unknown"),
          ":pid": String(ev?.product_id ?? "")
        }
      })
    );

    return json(200, { ok: true }, event);
  } catch (e: any) {
    console.error("revenuecatWebhook error:", e);
    return errorJson(500, "INTERNAL_ERROR", "Webhook processing failed", event);
  }
};
