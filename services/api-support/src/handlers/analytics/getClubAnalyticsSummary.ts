import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { errorJson, json } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { requireClubAdminOrOwner } from "../../../../src/middleware/requireClubAdmin";
import { clubPK, clubAnalyticsPK, clubAnalyticsSK, clubUserActivityGsiPK } from "../../../../shared/src/db/keys";
import { requireProFeature } from "../../../../api/src/billing/ownerPlan";

function dayFromIso(iso: string) {
  return iso.slice(0, 10);
}

function isoDaysAgo(daysAgo: number) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString();
}

function dayDaysAgo(daysAgo: number) {
  return dayFromIso(isoDaysAgo(daysAgo));
}

function getQueryParam(event: any, key: string) {
  return event?.queryStringParameters?.[key] ?? null;
}

function clamp0(n: number) {
  return Math.max(0, Number.isFinite(n) ? n : 0);
}

async function countActiveSince(clubId: string, isoCutoff: string) {
  const pk = clubUserActivityGsiPK(clubId);
  const skMin = `LASTACTIVE#${isoCutoff}`;

  let count = 0;
  let lastKey: any = undefined;

  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUB_USER_ACTIVITY_TABLE!,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk AND GSI1SK >= :sk",
        ExpressionAttributeValues: {
          ":pk": pk,
          ":sk": skMin
        },
        ExclusiveStartKey: lastKey,
        Select: "COUNT"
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

    const clubId = event?.pathParameters?.clubId as string;
    if (!clubId) {
      return errorJson(400, "BAD_REQUEST", "Missing clubId", event);
    }

    const guard = await requireClubAdminOrOwner(clubId, authed.userId, event);
    if (guard) return guard;

    const gate = await requireProFeature(clubId, "analytics", event, "Upgrade to Pro to access analytics.");
    if (gate) return gate;

    const daysParam = getQueryParam(event, "days");
    const windowDays =
      daysParam && !Number.isNaN(Number(daysParam))
        ? Math.max(1, Math.min(90, Number(daysParam)))
        : 30;

    const clubRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) }
      })
    );

    const club = clubRes.Item as any | undefined;
    const membersTotal = Number(club?.memberCount ?? 0);

    const cutoff7 = isoDaysAgo(7);
    const cutoff30 = isoDaysAgo(30);

    const [active7d, active30d] = await Promise.all([
      countActiveSince(clubId, cutoff7),
      countActiveSince(clubId, cutoff30)
    ]);

    const fromDay = dayDaysAgo(windowDays);
    const toDay = dayFromIso(new Date().toISOString());

    let lastKey: any = undefined;
    const totals = {
      eventRsvps: 0,
      eventUnrsvps: 0,
      eventCheckins: 0,
      postsCreated: 0,
      postLikes: 0,
      postComments: 0,
      membersNew: 0,
      membersLeft: 0
    };

    do {
      const res = await ddb.send(
        new QueryCommand({
          TableName: process.env.CLUB_ANALYTICS_DAILY_TABLE!,
          KeyConditionExpression: "PK = :pk AND SK BETWEEN :from AND :to",
          ExpressionAttributeValues: {
            ":pk": clubAnalyticsPK(clubId),
            ":from": clubAnalyticsSK(fromDay),
            ":to": clubAnalyticsSK(toDay)
          },
          ExclusiveStartKey: lastKey
        })
      );

      for (const it of res.Items ?? []) {
        const row: any = it;
        totals.eventRsvps += Number(row.eventRsvps ?? 0);
        totals.eventUnrsvps += Number(row.eventUnrsvps ?? 0);
        totals.eventCheckins += Number(row.eventCheckins ?? 0);
        totals.postsCreated += Number(row.postsCreated ?? 0);
        totals.postLikes += Number(row.postLikes ?? 0);
        totals.postComments += Number(row.postComments ?? 0);
        totals.membersNew += Number(row.membersNew ?? 0);
        totals.membersLeft += Number(row.membersLeft ?? 0);
      }

      lastKey = res.LastEvaluatedKey;
    } while (lastKey);

    const safeTotals = {
      eventRsvps: clamp0(totals.eventRsvps),
      eventUnrsvps: clamp0(totals.eventUnrsvps),
      eventCheckins: clamp0(totals.eventCheckins),
      postsCreated: clamp0(totals.postsCreated),
      postLikes: clamp0(totals.postLikes),
      postComments: clamp0(totals.postComments),
      membersNew: clamp0(totals.membersNew),
      membersLeft: clamp0(totals.membersLeft)
    };

    return json(
      200,
      {
        clubId,
        membersTotal,
        active7d,
        active30d,
        windowDays,
        lastNDays: safeTotals
      },
      event
    );
  } catch (err) {
    console.error("analyticsSummary error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to load analytics summary", event);
  }
};
