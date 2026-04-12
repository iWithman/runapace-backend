import { forbidden } from "@runapace/shared/middleware/http";
import { getClubById } from "@runapace/shared/middleware/requireClubOwner";
import { isSubActive, PLANS, type EntitlementKey } from "./plans";
import { getSubscriptionOrDefault } from "./subscriptionRepo";

export async function loadClubSubscription(clubId: string) {
  const club = await getClubById(clubId);
  if (!club) return { ok: false as const, err: "Club not found" as const };

  const sub = await getSubscriptionOrDefault(clubId, club.ownerUserId);
  return { ok: true as const, club, sub };
}

export async function requireEntitlement(clubId: string, key: EntitlementKey, event: any) {
  const r = await loadClubSubscription(clubId);
  if (!r.ok) return forbidden(r.err, event);

  const { sub } = r;
  if (!isSubActive(sub.status)) return forbidden("Subscription inactive", event);

  const ok = PLANS[sub.plan].entitlements[key] === true;
  if (!ok) return forbidden(`Requires Pro: ${key}`, event);

  return null;
}

export async function requirePro(clubId: string, event: any) {
  const r = await loadClubSubscription(clubId);
  if (!r.ok) return forbidden(r.err, event);

  const { sub } = r;
  if (!isSubActive(sub.status)) return forbidden("Subscription inactive", event);

  if (sub.plan !== "pro") return forbidden("Requires Pro plan", event);
  return null;
}
