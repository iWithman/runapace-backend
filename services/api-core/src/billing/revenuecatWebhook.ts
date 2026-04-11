import { errorJson, json } from "../../../src/middleware/http";
import { syncOwnerPlanFromRevenueCat } from "../billing/ownerPlanSync";

function getHeader(event: any, name: string) {
  const h = event?.headers ?? {};
  const lower = name.toLowerCase();
  return h[name] ?? h[lower] ?? h[Object.keys(h).find(k => k.toLowerCase() === lower) as any];
}

function rawBodyFromEvent(event: any) {
  const bodyStr = typeof event?.body === "string" ? event.body : JSON.stringify(event?.body ?? {});
  if (event?.isBase64Encoded) {
    return Buffer.from(bodyStr, "base64").toString("utf8");
  }
  return bodyStr;
}

function getAppUserId(payload: any): string {
  return String(
    payload?.event?.app_user_id ??
    payload?.app_user_id ??
    ""
  );
}

export const handler = async (event: any) => {
  try {
    const expectedAuth = process.env.REVENUECAT_WEBHOOK_AUTH || "";

    if (!expectedAuth) {
      return errorJson(500, "INTERNAL_ERROR", "Webhook auth missing", event);
    }

    const auth = String(getHeader(event, "Authorization") ?? "");

    if (auth !== expectedAuth) {
      return errorJson(401, "UNAUTHORIZED", "Invalid webhook auth", event);
    }

    const raw = rawBodyFromEvent(event);
    const payload = JSON.parse(raw);

    const userId = String(payload?.event?.app_user_id ?? "");
    if (!userId) {
      return errorJson(400, "BAD_REQUEST", "Missing app_user_id", event);
    }

    await syncOwnerPlanFromRevenueCat(userId);

    return json(200, { ok: true }, event);

  } catch (err) {
    console.error("revenuecatWebhook error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Webhook failed", event);
  }
};