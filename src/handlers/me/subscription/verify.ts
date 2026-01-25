// src/handlers/billing/verifySubscription.ts

import { syncOwnerPlanFromRevenueCat } from "../../../billing/ownerPlanSync";
import { errorJson, json } from "../../../middleware/http";
import { requireActiveUser } from "../../../middleware/requireActiveUser";
import { requireAuth } from "../../../middleware/requireAuth";


export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const out = await syncOwnerPlanFromRevenueCat(authed.userId);

    return json(
      200,
      {
        ok: true,
        ownerPlan: out.ownerPlan,
        entitlement: out.entitlement,
        revenuecat: out.rc
      },
      event
    );
  } catch (e: any) {
    console.error("verifySubscription error:", e);
    return errorJson(500, "INTERNAL_ERROR", "Failed to verify subscription", event);
  }
};
