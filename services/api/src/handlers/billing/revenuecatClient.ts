// src/billing/revenuecatClient.ts
import { ApiError } from "@runapace/shared/middleware/http"; // if you don't have this, remove and throw Error
// ^ If you don't have ApiError here, just use `throw new Error(...)`

type RevenueCatSubscriberResponse = any;

/**
 * Calls RevenueCat REST API:
 * GET /v1/subscribers/{app_user_id}
 *
 * Requires secret key:
 *   REVENUECAT_SECRET_API_KEY
 */
export async function getRevenueCatSubscriber(appUserId: string): Promise<RevenueCatSubscriberResponse> {
  const secret = process.env.REVENUECAT_SECRET_API_KEY;
  if (!secret) {
    throw new Error("Missing REVENUECAT_SECRET_API_KEY");
  }

  const url = `https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(appUserId)}`;

  const res = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
      "X-Platform": "server"
    }
  });

  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (!res.ok) {
    const msg =
      json?.message ||
      json?.error ||
      `RevenueCat subscriber fetch failed (HTTP ${res.status})`;

    throw new Error(msg);
  }

  return json;
}

export function computePlanFromSubscriber(
  rc: any,
  entitlementId: string
): {
  ownerPlan: "free" | "pro";
  entitlement: any | null;
} {
  const entitlements = rc?.subscriber?.entitlements ?? {};
  const ent = entitlements?.[entitlementId] ?? null;

  if (!ent) return { ownerPlan: "free", entitlement: null };

  const expires = ent?.expires_date ? Date.parse(ent.expires_date) : null;
  const now = Date.now();

  const isActive =
    ent?.is_active === true ||
    ent?.isActive === true ||
    (expires !== null ? expires > now : true);

  return {
    ownerPlan: isActive ? "pro" : "free",
    entitlement: ent
  };
}


export type RevenueCatSubscriber = {
  subscriber?: {
    original_app_user_id?: string;
    management_url?: string | null;

    entitlements?: Record<
      string,
      {
        expires_date?: string | null;
        purchase_date?: string | null;
        product_identifier?: string | null;
      }
    >

    subscriptions?: Record<
      string,
      {
        expires_date?: string | null;
        purchase_date?: string | null;
        original_purchase_date?: string | null;
        store?: "app_store" | "play_store" | string;
        is_sandbox?: boolean;
        ownership_type?: string;
        unsubscribe_detected_at?: string | null;
        billing_issues_detected_at?: string | null;
      }
    >

    original_purchase_date?: string | null;
    original_application_version?: string | null;
    first_seen?: string | null;
    last_seen?: string | null;

    // iOS fields (may be present):
    original_purchase_date_ms?: number;
    original_transaction_id?: string;

    // Google fields may be under subscriptions metadata; tokens/order ids are NOT always returned.
  };
};

const RC_BASE = "https://api.revenuecat.com/v1";

function getRcSecret(): string {
  const key = process.env.REVENUECAT_SECRET_API_KEY;
  if (!key) throw new Error("Missing REVENUECAT_SECRET_API_KEY env var");
  return key;
}

export async function rcGetSubscriber(appUserId: string): Promise<RevenueCatSubscriber> {
  const key = getRcSecret();

  const res = await fetch(`${RC_BASE}/subscribers/${encodeURIComponent(appUserId)}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "X-Platform": "server"
    }
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`RevenueCat GET subscriber failed: ${res.status} ${text}`);
  }

  return JSON.parse(text);
}
