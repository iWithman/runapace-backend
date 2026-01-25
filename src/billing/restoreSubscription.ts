// functions/billing/restoreSubscription.ts
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../src/db/dynamo";
import { requireAuth } from "../../src/middleware/requireAuth";
import { requireActiveUser } from "../../src/middleware/requireActiveUser";
import { errorJson, forbidden, json, notFound } from "../../src/middleware/http";
import { clubPK } from "../../src/db/keys";

import { syncOwnerPlanFromRevenueCat } from "../../src/billing/ownerPlanSync";
import { setSubscriptionState } from "../../src/billing/subscriptionRepo";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = String(event.pathParameters?.clubId ?? "");
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const clubRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) },
      })
    );
    const club = clubRes.Item as any;
    if (!club) return notFound("Club not found", event);

    const ownerUserId = String(club.ownerUserId ?? "");
    if (!ownerUserId) return errorJson(500, "INTERNAL_ERROR", "Club missing ownerUserId", event);

    if (ownerUserId !== authed.userId) {
      return forbidden("Only the club owner can restore subscription", event);
    }

    const synced = await syncOwnerPlanFromRevenueCat(ownerUserId);

    // 2) (Recommended) Mirror to CLUB_BILLING_TABLE for club-level gating
    // If you don't want this yet, you can remove this block.
    const plan = synced.ownerPlan === "pro" ? "pro" : "free";

    await setSubscriptionState({
      clubId,
      ownerUserId,
      plan,
      status: "active",
      store: (synced.entitlement?.store === "PLAY_STORE" || synced.entitlement?.store === "google")
        ? "google"
        : (synced.entitlement?.store === "APP_STORE" || synced.entitlement?.store === "apple")
        ? "apple"
        : "none",
      productId: synced.entitlement?.product_identifier ?? null,
      currentPeriodEnd: synced.entitlement?.expires_date ?? null,
      renewalDate: synced.entitlement?.expires_date ?? null,
      // keep apple/google ids null for now unless you decide to store them
      appleOriginalTransactionId: null,
      appleLatestTransactionId: null,
      googlePurchaseToken: null,
      googleOrderId: null
    });

    return json(
      200,
      {
        ok: true,
        clubId,
        ownerUserId,
        ownerPlan: synced.ownerPlan,
        entitlement: synced.entitlement ?? null
      },
      event
    );
  } catch (err: any) {
    console.error("restoreSubscription error:", err);
    return errorJson(
      500,
      "INTERNAL_ERROR",
      err?.message ? String(err.message) : "Failed to restore subscription",
      event
    );
  }
};
