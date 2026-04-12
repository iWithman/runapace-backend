import { GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import {
  clubBillingPK,
  clubBillingSK,
  billingStoreGsiPK,
  billingStoreGsiSK
} from "@runapace/shared/db/keys";
import type { ClubSubscription, PlanId, SubStatus } from "./types";

const TABLE = process.env.CLUB_BILLING_TABLE!;

export async function getSubscription(clubId: string): Promise<ClubSubscription | null> {
  const res = await ddb.send(
    new GetCommand({
      TableName: TABLE,
      Key: { PK: clubBillingPK(clubId), SK: clubBillingSK() }
    })
  );
  return (res.Item as ClubSubscription) ?? null;
}

export async function getSubscriptionOrDefault(
  clubId: string,
  ownerUserId: string
): Promise<ClubSubscription> {
  const existing = await getSubscription(clubId);
  if (existing) return existing;

  const now = new Date().toISOString();

  const item: ClubSubscription = {
    PK: clubBillingPK(clubId),
    SK: clubBillingSK(),
    clubId,
    ownerUserId,
    plan: "free",
    status: "active",
    store: "none",
    currentPeriodEnd: null,
    renewalDate: null,
    createdAt: now,
    updatedAt: now
  };

  await ddb.send(
    new PutCommand({
      TableName: TABLE,
      Item: item,
      ConditionExpression: "attribute_not_exists(PK)"
    })
  );

  return item;
}

export async function setSubscriptionState(params: {
  clubId: string;
  ownerUserId: string;
  plan: PlanId;
  status: SubStatus;
  store: "none" | "apple" | "google";
  productId?: string | null;

  appleOriginalTransactionId?: string | null;
  appleLatestTransactionId?: string | null;

  googlePurchaseToken?: string | null;
  googleOrderId?: string | null;

  currentPeriodEnd?: string | null;
  renewalDate?: string | null;
}) {
  const now = new Date().toISOString();

  const storeId =
    params.store === "apple"
      ? params.appleOriginalTransactionId ?? null
      : params.store === "google"
      ? params.googlePurchaseToken ?? null
      : null;

  const setParts: string[] = [
    "SET #clubId = :clubId",
    "#ownerUserId = :ownerUserId",
    "#plan = :plan",
    "#status = :status",
    "#store = :store",
    "#currentPeriodEnd = :cpe",
    "#renewalDate = :rd",
    "#updatedAt = :u",

    "#appleOriginalTransactionId = :aotid",
    "#appleLatestTransactionId = :altid",
    "#appleProductId = :aprod",

    "#googlePurchaseToken = :gtok",
    "#googleOrderId = :goid",
    "#googleProductId = :gprod"
  ];

  const removeParts: string[] = [];

  const exprValues: Record<string, any> = {
    ":clubId": params.clubId,
    ":ownerUserId": params.ownerUserId,
    ":plan": params.plan,
    ":status": params.status,
    ":store": params.store,
    ":cpe": params.currentPeriodEnd ?? null,
    ":rd": params.renewalDate ?? null,
    ":u": now,

    ":aotid": params.appleOriginalTransactionId ?? null,
    ":altid": params.appleLatestTransactionId ?? null,
    ":aprod": params.store === "apple" ? params.productId ?? null : null,

    ":gtok": params.googlePurchaseToken ?? null,
    ":goid": params.googleOrderId ?? null,
    ":gprod": params.store === "google" ? params.productId ?? null : null
  };

  if (storeId && params.store !== "none") {
    setParts.push("#GSI1PK = :g1pk", "#GSI1SK = :g1sk");
    exprValues[":g1pk"] = billingStoreGsiPK(params.store, storeId);
    exprValues[":g1sk"] = billingStoreGsiSK(params.clubId);
  } else {
    // REMOVE (never set to null)
    removeParts.push("#GSI1PK", "#GSI1SK");
  }

  const UpdateExpression =
    setParts.join(", ") + (removeParts.length ? " REMOVE " + removeParts.join(", ") : "");

  await ddb.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: clubBillingPK(params.clubId), SK: clubBillingSK() },
      UpdateExpression,
      ExpressionAttributeNames: {
        "#clubId": "clubId",
        "#ownerUserId": "ownerUserId",
        "#plan": "plan",
        "#status": "status",
        "#store": "store",
        "#currentPeriodEnd": "currentPeriodEnd",
        "#renewalDate": "renewalDate",
        "#updatedAt": "updatedAt",

        "#GSI1PK": "GSI1PK",
        "#GSI1SK": "GSI1SK",

        "#appleOriginalTransactionId": "appleOriginalTransactionId",
        "#appleLatestTransactionId": "appleLatestTransactionId",
        "#appleProductId": "appleProductId",

        "#googlePurchaseToken": "googlePurchaseToken",
        "#googleOrderId": "googleOrderId",
        "#googleProductId": "googleProductId"
      },
      ExpressionAttributeValues: exprValues
    })
  );
}

