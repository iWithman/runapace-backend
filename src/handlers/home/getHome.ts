import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { json, errorJson } from "../../middleware/http";
import { decodeCursor, encodeCursor } from "../../db/pagination";
import {
  clubMembersGsiPK,
  inviteEmailGsiPK,
  rsvpGsiPK,
  clubFeedPK,
  clubPK,
  userPK
} from "../../db/keys";
import { queryNearbyClubs } from "../clubs/_nearbyQuery";

const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));
const lower = (s?: string | null) => (s || "").trim().toLowerCase();
const asNum = (v: any) => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function createdAtFromActSK(sk: string) {
  const parts = String(sk).split("#"); // ACT#<iso>#<id>
  return parts.length >= 3 ? parts[1] : null;
}

async function batchGetClubsById(clubIds: string[]) {
  const out = new Map<string, any>();
  const uniq = Array.from(new Set(clubIds.filter(Boolean)));

  // Dynamo BatchGet max 100 keys
  for (let i = 0; i < uniq.length; i += 100) {
    const slice = uniq.slice(i, i + 100);
    const res = await ddb.send(
      new BatchGetCommand({
        RequestItems: {
          [process.env.CLUBS_TABLE!]: {
            Keys: slice.map((id) => ({ PK: clubPK(id) })),
          },
        },
      })
    );

    const items = (res.Responses?.[process.env.CLUBS_TABLE!] ?? []) as any[];
    for (const it of items) {
      if (it?.clubId) out.set(String(it.clubId), it);
      else if (it?.PK) out.set(String(it.PK).replace("CLUB#", ""), it);
    }
  }

  return out;
}

async function batchGetUsersById(userIds: string[]) {
  const out = new Map<string, any>();
  const uniq = Array.from(new Set(userIds.filter(Boolean)));

  for (let i = 0; i < uniq.length; i += 100) {
    const slice = uniq.slice(i, i + 100);
    const res = await ddb.send(
      new BatchGetCommand({
        RequestItems: {
          [process.env.USERS_TABLE!]: {
            Keys: slice.map((id) => ({ PK: userPK(id) })),
          },
        },
      })
    );

    const items = (res.Responses?.[process.env.USERS_TABLE!] ?? []) as any[];
    for (const it of items) {
      if (it?.userId) out.set(String(it.userId), it);
      else if (it?.PK) out.set(String(it.PK).replace("USER#", ""), it);
    }
  }

  return out;
}

async function getEventById(eventId: string) {
  const resp = await ddb.send(
    new QueryCommand({
      TableName: process.env.EVENTS_TABLE!,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: {
        ":pk": `EVENT#${eventId}`,
      },
      Limit: 1,
    })
  );

  return resp.Items?.[0] ?? null;
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const qs = event?.queryStringParameters || {};
    const limit = clamp(Number(qs.limit || 20), 1, 50);
    const cursor = qs.cursor || null;

    const lat = asNum(qs.lat);
    const lng = asNum(qs.lng);

    const cur = cursor ? decodeCursor(cursor) : null;
    const watermark = cur?.createdAt || null;

    const emailLower = lower((authed as any).email);

    // 1) My clubs (ClubMembersTable GSI1)
    const myClubsResp = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUB_MEMBERS_TABLE!,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :sk)",
        ExpressionAttributeValues: {
          ":pk": clubMembersGsiPK(authed.userId),
          ":sk": "CLUB#",
        },
        ProjectionExpression: "clubId, clubName, GSI1SK",
        Limit: 50,
      })
    );

    const clubIds: string[] =
      (myClubsResp.Items || [])
        .map((x: any) => x.clubId || String(x.GSI1SK || "").replace("CLUB#", ""))
        .filter(Boolean);

    // 2) Next run (EventRsvpsTable GSI1 ordered by start)
    const nextRunResp = await ddb.send(
      new QueryCommand({
        TableName: process.env.EVENT_RSVPS_TABLE!,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :prefix)",
        ExpressionAttributeValues: {
          ":pk": rsvpGsiPK(authed.userId),
          ":prefix": "START#",
        },
        ScanIndexForward: true,
        Limit: 1,
      })
    );
    const nextRsvp = nextRunResp.Items?.[0] || null;

    // 3) Invites (ClubInvitesTable GSI1 by email)
    const invitesResp = emailLower
      ? await ddb.send(
          new QueryCommand({
            TableName: process.env.CLUB_INVITES_TABLE!,
            IndexName: "GSI1",
            KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :sk)",
            ExpressionAttributeValues: {
              ":pk": inviteEmailGsiPK(emailLower),
              ":sk": "CREATED#",
            },
            ScanIndexForward: false,
            Limit: 10,
          })
        )
      : { Items: [] as any[] };

    const invitesRaw = (invitesResp.Items || []).filter(
      (i: any) => (i.status || "pending") === "pending"
    );

    // 4) Feed (merge club feeds from ClubFeedTable)
    const perClub = Math.max(3, Math.ceil(limit / Math.max(1, Math.min(6, clubIds.length || 1))));
    const maxClubsToRead = 12;

    const chunks = await Promise.all(
      clubIds.slice(0, maxClubsToRead).map(async (clubId) => {
        const resp = await ddb.send(
          new QueryCommand({
            TableName: process.env.CLUB_FEED_TABLE!,
            KeyConditionExpression: "PK = :pk AND begins_with(SK, :sk)",
            ExpressionAttributeValues: {
              ":pk": clubFeedPK(clubId),
              ":sk": "ACT#",
            },
            ScanIndexForward: false,
            Limit: perClub,
          })
        );
        return resp.Items || [];
      })
    );

    let merged = chunks.flat();

    if (watermark) {
      merged = merged.filter((x: any) => {
        const createdAt = x.createdAt || createdAtFromActSK(x.SK);
        return createdAt && createdAt < watermark;
      });
    }

    merged.sort((a: any, b: any) => {
      const ta = a.createdAt || createdAtFromActSK(a.SK) || "";
      const tb = b.createdAt || createdAtFromActSK(b.SK) || "";
      return tb.localeCompare(ta);
    });

    const feedItems = merged.slice(0, limit);
    const last = feedItems[feedItems.length - 1];
    const lastCreatedAt = last ? (last.createdAt || createdAtFromActSK(last.SK)) : null;
    const nextCursor = lastCreatedAt ? encodeCursor({ createdAt: lastCreatedAt }) : null;

    const inviteClubIds = invitesRaw.map((i: any) => String(i.clubId || "").trim()).filter(Boolean);
    const feedClubIds = feedItems.map((x: any) => String(x.clubId || "").trim()).filter(Boolean);

    const nextRunClubId = nextRsvp?.clubId ? String(nextRsvp.clubId) : null;

    const clubsToHydrate = [
      ...clubIds,
      ...inviteClubIds,
      ...feedClubIds,
      ...(nextRunClubId ? [nextRunClubId] : []),
    ];

    const clubsById = await batchGetClubsById(clubsToHydrate);
    
    const actorIds = feedItems
      .map((x: any) => x.actorUserId || x.userId || null)
      .filter(Boolean)
      .map(String);

    const usersById = actorIds.length ? await batchGetUsersById(actorIds) : new Map<string, any>();

    const nextRun = await normalizeNextRun(nextRsvp);
    
    if (nextRun?.eventId) {
      const ev = await getEventById(nextRun.eventId);
      if (ev) {
        nextRun.clubId = nextRun.clubId ?? ev.clubId ?? null;
        nextRun.title = nextRun.title ?? ev.title ?? null;

        const loc = ev.location;
        const placeName =
          typeof loc === "string"
            ? loc
            : loc?.placeName || loc?.name || null;

        nextRun.locationLabel = nextRun.locationLabel ?? placeName ?? null;
      }
    }
    
    const invites = invitesRaw.map((i: any) => {
      const clubId = String(i.clubId || (i.PK ? String(i.PK).replace("CLUB#", "") : ""));
      const club = clubId ? clubsById.get(clubId) : null;

      return {
        inviteId: i.inviteId || (i.SK ? String(i.SK).replace("INVITE#", "") : null),
        clubId: clubId || null,
        clubName: i.clubName ?? club?.name ?? null,
        homeCity: i.homeCity ?? club?.homeCity ?? club?.city ?? null,
        role: i.role ?? "member",
      };
    });

    
    const feed = feedItems.map((x: any) => normalizeActivityHydrated(x, clubsById, usersById));

    const radiusMiles = clamp(Number(qs.radiusMiles ?? 30), 1, 200);

    console.log("homeGet suggested radiusMiles =", radiusMiles, "lat/lng =", lat, lng);

    const suggestedClubs =
      lat != null && lng != null
        ? await queryNearbyClubs({
            lat,
            lng,
            radiusMiles,
            limit: 10,
            excludeClubIds: new Set(clubIds)
          })
        : [];

    return json(
      200,
      {
        ok: true,
        nextRun,
        invites,
        feed: { items: feed, nextCursor },
        suggestedClubs
      },
      event
    );
  } catch (err) {
    console.error("homeGet error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to load home", event);
  }
};

async function normalizeNextRun(r: any) {
  if (!r) return null;

  const gsi = String(r.GSI1SK || ""); 
  const startsAt =
    r.startAt ||
    (gsi.includes("START#") ? gsi.split("START#")[1]?.split("#EVENT#")[0] : null);

  const eventId = r.eventId || (gsi.includes("#EVENT#") ? gsi.split("#EVENT#")[1] : null);

  return {
    eventId,
    clubId: r.clubId ?? null,
    title: r.title ?? null,
    startsAt,
    locationLabel: r.locationLabel ?? null,
    distanceMiles: r.distanceMiles ?? null,
    rsvpStatus: r.status ?? "going"
  };
}

function normalizeActivityHydrated(
  x: any,
  clubsById: Map<string, any>,
  usersById: Map<string, any>
) {
  const clubId = x.clubId ? String(x.clubId) : null;
  const club = clubId ? clubsById.get(clubId) : null;

  const actorUserId = x.actorUserId || x.userId || null;
  const actor = actorUserId ? usersById.get(String(actorUserId)) : null;

  const loc = x.locationLabel;
  const locLabel =
    typeof loc === "string"
      ? loc
      : loc?.placeName || loc?.name || null;

  return {
    id: x.activityId || (x.SK ? String(x.SK).split("#").slice(-1)[0] : null),
    type: x.type,
    clubId,
    clubName: x.clubName ?? club?.name ?? null,

    actorDisplayName: x.actorDisplayName ?? actor?.displayName ?? null,
    actorAvatarUrl: x.actorAvatarUrl ?? actor?.avatarUrl ?? null,

    createdAtISO: x.createdAt || createdAtFromActSK(x.SK),

    postId: x.postId ?? null,
    content: x.contentSnippet ?? x.content ?? null,
    likeCount: x.likeCount ?? 0,
    commentCount: x.commentCount ?? 0,

    eventId: x.eventId ?? null,
    title: x.title ?? null,
    startsAtISO: x.startsAtISO ?? null,
    locationLabel: locLabel
  };
}
