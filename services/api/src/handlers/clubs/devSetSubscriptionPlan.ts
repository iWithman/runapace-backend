import { requireAuth } from "../../../../src/middleware/requireAuth";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { errorJson, forbidden, json } from "../../../../src/middleware/http";
import { setSubscriptionState } from "../../billing/subscriptionRepo";
import type { PlanId, SubStatus } from "../../billing/types";
import { getClubById, requireClubOwner } from "../../../../src/middleware/requireClubOwner";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { userPK } from "../../../../shared/src/db/keys";
import { nowISO } from "../../../../src/utils/now";



function isDevStage() {
  const stage = process.env.STAGE || process.env.NODE_ENV || "";
  return stage !== "prod" && stage !== "production";
}

export const handler = async (event: any) => {
  try {
    if (!isDevStage()) return forbidden("Not available in production", event);

    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const ownerGuard = await requireClubOwner(clubId, authed.userId, event);
    if (ownerGuard) return ownerGuard;

    const body = event.body ? JSON.parse(event.body) : {};
    const plan = (body?.plan as PlanId) ?? "free";
    const status = (body?.status as SubStatus) ?? "active";

    if (plan !== "free" && plan !== "pro") {
      return errorJson(400, "BAD_REQUEST", "Invalid plan (free|pro)", event);
    }

    if (!["active", "trialing", "past_due", "canceled"].includes(status)) {
      return errorJson(400, "BAD_REQUEST", "Invalid status", event);
    }

    const club = await getClubById(clubId);
    if (!club) return errorJson(404, "NOT_FOUND", "Club not found", event);

    await setSubscriptionState({
      clubId,
      ownerUserId: club.ownerUserId,
      plan,
      status,
      store: "none",
      productId: null,
      currentPeriodEnd: null,
      renewalDate: null,
      appleOriginalTransactionId: null,
      appleLatestTransactionId: null,
      googlePurchaseToken: null,
      googleOrderId: null
    });

    const ownerUserId = club.ownerUserId; 

    await ddb.send(
      new UpdateCommand({
        TableName: process.env.USERS_TABLE!,
        Key: { PK: userPK(ownerUserId) },
        UpdateExpression: "SET #ownerPlan = :p, #ownerPlanUpdatedAt = :u",
        ExpressionAttributeNames: {
          "#ownerPlan": "ownerPlan",
          "#ownerPlanUpdatedAt": "ownerPlanUpdatedAt"
        },
        ExpressionAttributeValues: {
          ":p": body.plan, // "free" | "pro"
          ":u": nowISO()
        }
      })
    );


    return json(200, { ok: true, clubId, plan, status }, event);
  } catch (e: any) {
    console.error("devSetSubscriptionPlan error", e);
    return errorJson(500, "INTERNAL_ERROR", "Failed to set subscription plan", event);
  }
};
