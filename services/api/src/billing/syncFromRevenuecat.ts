// billing/syncFromRevenueCat.ts
import type { PlanId, SubStatus } from "./types";
import { rcGetSubscriber } from "./revenuecatClient";
import { setSubscriptionState } from "./subscriptionRepo";

function toIsoOrNull(v: any): string | null {
  if (!v) return null;
  const s = String(v);
  return s;
}

function isEntitlementActive(ent: any): boolean {
  const exp = ent?.expires_date;
  if (!exp) return true;
  const t = Date.parse(exp);
  if (!Number.isFinite(t)) return false;
  return t > Date.now();
}

export async function syncClubSubscriptionFromRevenueCat(params: {
  clubId: string;
  ownerUserId: string;
  entitlementId?: string;
}) {
  const entitlementId = params.entitlementId ?? "pro";

  const data = await rcGetSubscriber(params.ownerUserId);
  const sub = data?.subscriber ?? {};

  const ent = sub?.entitlements?.[entitlementId];

  const hasPro = !!ent && isEntitlementActive(ent);
  const plan: PlanId = hasPro ? "pro" : "free";

  const status: SubStatus = "active"; 

  const productId = ent?.product_identifier ?? null;

  let store: "none" | "apple" | "google" = "none";
  if (productId && sub?.subscriptions?.[productId]?.store) {
    const s = String(sub.subscriptions[productId].store);
    if (s === "app_store") store = "apple";
    if (s === "play_store") store = "google";
  }

  const currentPeriodEnd = toIsoOrNull(ent?.expires_date);

  const renewalDate = currentPeriodEnd;

  // We don’t always get these reliably from RC for Google.
  // Keep them nullable; webhook can populate more later if you add it.
  const appleOriginalTransactionId = (sub as any)?.original_transaction_id ?? null;

  await setSubscriptionState({
    clubId: params.clubId,
    ownerUserId: params.ownerUserId,
    plan,
    status,
    store,
    productId,

    appleOriginalTransactionId: store === "apple" ? appleOriginalTransactionId : null,
    appleLatestTransactionId: null,

    googlePurchaseToken: null,
    googleOrderId: null,

    currentPeriodEnd,
    renewalDate
  });

  return {
    plan,
    status,
    store,
    productId,
    currentPeriodEnd,
    renewalDate,
    entitlementActive: hasPro
  };
}
