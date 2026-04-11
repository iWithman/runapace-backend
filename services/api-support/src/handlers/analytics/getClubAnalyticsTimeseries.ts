import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { errorJson, json } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { requireClubAdminOrOwner } from "../../../../src/middleware/requireClubAdmin";
import { clubAnalyticsPK, clubAnalyticsSK } from "../../../../shared/src/db/keys";
import { requireProForClubFeature } from "../../../../api/src/billing/requireProForClubFeature";

function dayFromIso(iso: string) {
  return iso.slice(0, 10);
}

function isDay(s: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(s);
}

function daysAgo(n: number) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return dayFromIso(d.toISOString());
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event?.pathParameters?.clubId as string;
    if (!clubId) return errorJson(400, "BAD_REQUEST", "Missing clubId", event);

    const guard = await requireClubAdminOrOwner(clubId, authed.userId, event);
    if (guard) return guard;

    const planGate = await requireProForClubFeature(clubId, "analytics", event);
    if (planGate) return planGate;

    const qs = event?.queryStringParameters ?? {};
    const from = String(qs.from ?? daysAgo(30));
    const to = String(qs.to ?? dayFromIso(new Date().toISOString()));

    if (!isDay(from) || !isDay(to)) {
      return errorJson(400, "BAD_REQUEST", "from/to must be YYYY-MM-DD", event);
    }

    let lastKey: any = undefined;
    const days: any[] = [];

    do {
      const res = await ddb.send(
        new QueryCommand({
          TableName: process.env.CLUB_ANALYTICS_DAILY_TABLE!,
          KeyConditionExpression: "PK = :pk AND SK BETWEEN :from AND :to",
          ExpressionAttributeValues: {
            ":pk": clubAnalyticsPK(clubId),
            ":from": clubAnalyticsSK(from),
            ":to": clubAnalyticsSK(to)
          },
          ExclusiveStartKey: lastKey
        })
      );

      for (const it of res.Items ?? []) {
        const row: any = it;
        const sk: string = String(row.SK ?? "");
        const day = sk.startsWith("DAY#") ? sk.slice(4) : sk;

        days.push({
          day,
          membersNew: Number(row.membersNew ?? 0),
          membersLeft: Number(row.membersLeft ?? 0),
          postsCreated: Number(row.postsCreated ?? 0),
          postLikes: Number(row.postLikes ?? 0),
          postComments: Number(row.postComments ?? 0),
          eventRsvps: Number(row.eventRsvps ?? 0),
          eventUnrsvps: Number(row.eventUnrsvps ?? 0),
          eventCheckins: Number(row.eventCheckins ?? 0)
        });
      }

      lastKey = res.LastEvaluatedKey;
    } while (lastKey);

    days.sort((a, b) => String(a.day).localeCompare(String(b.day)));

    return json(200, { clubId, from, to, days }, event);
  } catch (err) {
    console.error("analyticsTimeseries error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to load analytics timeseries", event);
  }
};
