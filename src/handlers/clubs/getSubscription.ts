import { requireAuth } from "../../middleware/requireAuth";
import { requireActiveUser } from "../../middleware/requireActiveUser";
import { json, errorJson, forbidden } from "../../middleware/http";
import { getUserRole, isMember } from "../../services/authzService";
import { getSubscriptionOrDefault } from "../../billing/subscriptionRepo";
import { PLANS } from "../../billing/plans";
import { getClubById } from "../../middleware/requireClubOwner";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const role = await getUserRole(clubId, authed.userId);
    if (!isMember(role)) return forbidden("Members only", event);

    const club = await getClubById(clubId);
    if (!club) return errorJson(404, "NOT_FOUND", "Club not found", event);

    const sub = await getSubscriptionOrDefault(clubId, club.ownerUserId);

    const planCfg = PLANS[sub.plan];

    return json(
      200,
      {
        clubId,
        plan: sub.plan,
        status: sub.status,
        currentPeriodEnd: sub.currentPeriodEnd ?? null,
        renewalDate: sub.renewalDate ?? null,

        limits: planCfg.limits,
        entitlements: planCfg.entitlements,

        isOwner: club.ownerUserId === authed.userId,
        ownerUserId: club.ownerUserId
      },
      event
    );
  } catch (e: any) {
    console.error("getSubscription error", e);
    return errorJson(500, "INTERNAL_ERROR", "Server error", event);
  }
};
