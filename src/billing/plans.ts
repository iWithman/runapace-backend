import type { PlanId, SubStatus } from "./types";

export type EntitlementKey =
  | "advancedAnalytics"
  | "featuredListing"
  | "customBranding"
  | "multiAdmin"
  | "unlimitedEvents"
  | "unlimitedPosts";

export const PLANS: Record<
  PlanId,
  {
    rank: number;
    limits: {
      maxClubs: number;
      maxActiveEvents: number;
      maxMembers: number;
      maxAdmins: number;
      maxPostsPerMonth: number;
    };
    entitlements: Record<EntitlementKey, boolean>;
  }
> = {
  free: {
    rank: 0,
    limits: {
      maxClubs: 1,
      maxActiveEvents: 1,
      maxMembers: 50,
      maxAdmins: 1,
      maxPostsPerMonth: 10
    },
    entitlements: {
      advancedAnalytics: false,
      featuredListing: false,
      customBranding: false,
      multiAdmin: false,
      unlimitedEvents: false,
      unlimitedPosts: false
    }
  },
  pro: {
    rank: 1,
    limits: {
      maxClubs: 3,
      maxActiveEvents: Number.POSITIVE_INFINITY,
      maxMembers: Number.POSITIVE_INFINITY,
      maxAdmins: Number.POSITIVE_INFINITY
    },
    entitlements: {
      advancedAnalytics: true,
      featuredListing: true,
      customBranding: true,
      multiAdmin: true,
      unlimitedEvents: true,
      unlimitedPosts: true
    }
  }
};

export function isSubActive(status: SubStatus) {
  return status === "active" || status === "trialing";
}
