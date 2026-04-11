// src/billing/ownerPlanSync.ts
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { userPK } from "../db/keys";
import { computePlanFromSubscriber, getRevenueCatSubscriber } from "./revenuecatClient";
import { nowISO } from "../../../../src/utils/now";

export async function syncOwnerPlanFromRevenueCat(userId: string) {
  const rc = await getRevenueCatSubscriber(userId);
  const computed = computePlanFromSubscriber(rc, "pro");

  const updatedAt = nowISO();

  const lastSeen = rc?.subscriber?.last_seen ?? null;
  const managementUrl = rc?.subscriber?.management_url ?? null;

  const expiresAt = computed.entitlement?.expires_date ?? null;
  const productId = computed.entitlement?.product_identifier ?? null;
  const store = computed.entitlement?.store ?? null;

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(userId) },
      UpdateExpression:
        "SET #ownerPlan = :p, #ownerPlanUpdatedAt = :ua, #ownerPlanExpiresAt = :exp, #rcLastSeenAt = :ls, #rcManagementUrl = :mu, " +
        "#rcEntitlementExpiresAt = :exp, #rcProductId = :pid, #rcStore = :st",
      ExpressionAttributeNames: {
        "#ownerPlan": "ownerPlan",
        "#ownerPlanUpdatedAt": "ownerPlanUpdatedAt",
        "#ownerPlanExpiresAt": "ownerPlanExpiresAt",
        "#rcLastSeenAt": "rcLastSeenAt",
        "#rcManagementUrl": "rcManagementUrl",
        "#rcEntitlementExpiresAt": "rcEntitlementExpiresAt",
        "#rcProductId": "rcProductId",
        "#rcStore": "rcStore"
      },
      ExpressionAttributeValues: {
        ":p": computed.ownerPlan,
        ":ua": updatedAt,
        ":exp": expiresAt,
        ":ls": lastSeen,
        ":mu": managementUrl,
        ":pid": productId,
        ":st": store
      }
    })
  );

  return {
    ownerPlan: computed.ownerPlan,
    entitlement: computed.entitlement,
    rc: {
      lastSeen,
      managementUrl,
      expiresAt,
      productId,
      store
    }
  };
}