// src/handlers/billing/verifySubscription.ts

import { errorJson, json } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { syncOwnerPlanFromRevenueCat } from "./ownerPlanSync";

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
