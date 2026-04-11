import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { json, errorJson, forbidden } from "../../../../src/middleware/http";
import { getUserRole, isMember } from "../../../../src/services/authzService";
import { getSubscriptionOrDefault } from "../../billing/subscriptionRepo";
import { PLANS } from "../../billing/plans";
import { getClubById } from "../../../../src/middleware/requireClubOwner";
import { postPK } from "../../../../shared/src/db/keys";
import { ddb } from "../../../../shared/src/db/dynamo";
import { monthStartIsoUTC, nextMonthStartIsoUTC } from "../../../../src/utils/months";

async function countPostsSince(clubId: string, sinceIso: string) {
  const pk = postPK(clubId);
  const skMin = `POST#${sinceIso}`; // SK = POST#{createdAt}#{postId}

  let count = 0;
  let lastKey: any = undefined;

  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.POSTS_TABLE!,
        KeyConditionExpression: "PK = :pk AND SK >= :skMin",
        ExpressionAttributeValues: {
          ":pk": pk,
          ":skMin": skMin,
        },
        ExclusiveStartKey: lastKey,
        Select: "COUNT",
      })
    );

    count += res.Count ?? 0;
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);

  return count;
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const club = await getClubById(clubId);
    if (!club) return errorJson(404, "NOT_FOUND", "Club not found", event);

    const isOwner = club.ownerUserId === authed.userId;

    if (!isOwner) {
      const role = await getUserRole(clubId, authed.userId);
      if (!isMember(role)) return forbidden("Members only", event);
    }

    const sub = await getSubscriptionOrDefault(clubId, club.ownerUserId);

    const planCfg = PLANS[sub.plan];

    const POSTS_FREE_LIMIT = planCfg.limits.maxPostsPerMonth ?? 4;

    let posts: null | {
      limit: number;
      used: number;
      remaining: number;
      period: "month";
      periodStart: string;
      periodEnd: string;
      resetsAt: string; 
    } = null;

    if (sub.plan === "free") {
      const now = new Date().toISOString();
      const periodStart = monthStartIsoUTC(now);
      const periodEnd = nextMonthStartIsoUTC(now);

      const used = await countPostsSince(clubId, periodStart);
      const remaining = Math.max(0, POSTS_FREE_LIMIT - used);

      posts = {
        limit: POSTS_FREE_LIMIT,
        used,
        remaining,
        period: "month",
        periodStart,
        periodEnd,
        resetsAt: periodEnd
      };
    }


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
        posts,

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
