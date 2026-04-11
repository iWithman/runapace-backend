export type PlanId = "free" | "pro";
export type SubStatus = "active" | "trialing" | "past_due" | "canceled";

export type ClubSubscription = {
  PK: string;
  SK: string;

  clubId: string;
  ownerUserId: string;

  plan: PlanId;
  status: SubStatus;

  currentPeriodEnd?: string | null; 
  renewalDate?: string | null;    
  canceledAt?: string | null;

  store: "none" | "apple" | "google";

  appleOriginalTransactionId?: string | null;
  appleLatestTransactionId?: string | null;
  appleProductId?: string | null;

  googlePurchaseToken?: string | null;
  googleOrderId?: string | null;
  googleProductId?: string | null;

  // Reverse lookup for verification jobs / webhooks later
  GSI1PK?: string | null;
  GSI1SK?: string | null;

  createdAt: string;
  updatedAt: string;
};
