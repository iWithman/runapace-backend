import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "@runapace/shared/db/dynamo";
import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { json, errorJson } from "@runapace/shared/middleware/http";
import { decodeCursor, encodeCursor } from "@runapace/shared/utils/cursor";
import {
  clubMembersGsiPK,
  inviteEmailGsiPK,
  rsvpGsiPK,
  rsvpGsi2PK,
  rsvpGsi2SkFromEpoch,
  clubFeedPK,
  clubPK,
  userPK
} from "@runapace/shared/db/keys";
import { queryNearbyClubs } from "../clubs/_nearbyQuery";
import { signPublicMediaUrl } from "@runapace/shared/services/publicMediaService";

const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));
const lower = (s?: string | null) => (s || "").trim().toLowerCase();
const asNum = (v: any) => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function createdAtFromActSK(sk: string) {
  const parts = String(sk).split("#"); // ACT#<iso>#...
  return parts.length >= 3 ? parts[1] : null;
}

function isoToMs(iso?: string | null) {
  const t = iso ? Date.parse(String(iso)) : NaN;
  return Number.isFinite(t) ? t : 0;
}

function isoToEpochSeconds(iso?: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(String(iso));
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 1000);
}

type HydratedActor = {
  userId: string;
  displayName: string | null;
  avatarKey: string | null;
  avatarUrl?: string | null;
};

type FeedCard =
  | {
      kind: "post";
      id: string;
      clubId: string;
      clubName: string | null;
      clubImageKey: string | null;
      clubImageUrl?: string | null;
      actor: HydratedActor | null;
      createdAtISO: string | null;
      route: string;
      postId: string;
      content: string | null;
      mediaKeys: string[];
      mediaUrls?: string[];
      likeCount: number;
      commentCount: number;
    }
  | {
      kind: "event";
      id: string;
      clubId: string;
      clubName: string | null;
      clubImageKey: string | null;
      clubImageUrl?: string | null;
      actor: HydratedActor | null;
      createdAtISO: string | null;
      route: string;
      eventId: string;
      title: string | null;
      startsAtISO: string | null;
      locationLabel: string | null;
      rsvpCount: number | null;
    }
  | {
      kind: "rollup";
      id: string;
      clubId: string;
      clubName: string | null;
      clubImageKey: string | null;
      clubImageUrl?: string | null;
      createdAtISO: string | null;
      route: string;
      rollupType: "NEW_MEMBER" | "EVENT_RSVP" | "POST_REACTIONS";
      title: string;
      subtitle: string | null;
      actors: HydratedActor[];
      count: number;
      entity?: { kind: "event" | "post" | "member"; id: string | null };
    };

async function batchGetClubsById(clubIds: string[]) {
  const out = new Map<string, any>();
  const uniq = Array.from(new Set(clubIds.filter(Boolean).map(String)));

  for (let i = 0; i < uniq.length; i += 100) {
    const slice = uniq.slice(i, i + 100);

    const res = await ddb.send(
      new BatchGetCommand({
        RequestItems: {
          [process.env.CLUBS_TABLE!]: {
            Keys: slice.map((id) => ({ PK: clubPK(id) }))
          }
        }
      })
    );

    const items = (res.Responses?.[process.env.CLUBS_TABLE!] ?? []) as any[];

    for (const it of items) {
      const id =
        it?.clubId ||
        (it?.PK ? String(it.PK).replace("CLUB#", "") : null);

      if (id) {
        out.set(String(id), it);
      }
    }

    const foundIds = new Set(
      items
        .map((it: any) => it?.clubId || (it?.PK ? String(it.PK).replace("CLUB#", "") : null))
        .filter(Boolean)
        .map(String)
    );

    const missing = slice.filter((id) => !foundIds.has(String(id)));
    if (missing.length) {
      console.log("batchGetClubsById missing clubs", missing);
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
            Keys: slice.map((id) => ({ PK: userPK(id) }))
          }
        }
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

async function actorFrom(
  x: any,
  usersById: Map<string, any>,
  bucket: string
): Promise<HydratedActor | null> {
  const actorUserId = x?.actorUserId || x?.userId || null;
  if (!actorUserId) return null;

  const actor = usersById.get(String(actorUserId));
  const avatarKey = x?.actorAvatarKey ?? actor?.avatarKey ?? null;

  return {
    userId: String(actorUserId),
    displayName: x?.actorDisplayName ?? actor?.displayName ?? null,
    avatarKey,
    avatarUrl: await signPublicMediaUrl(bucket, avatarKey)
  };
}

async function clubFrom(
  clubId: string | null,
  clubsById: Map<string, any>,
  bucket: string
) {
  if (!clubId) return null;
  const club = clubsById.get(String(clubId));

  return {
    name: club?.name ?? null,
    imageKey: club?.imageKey ?? null,
    imageUrl: await signPublicMediaUrl(bucket, club?.imageKey)
  };
}

async function resolveClubFields(
  clubId: string | null,
  x: any,
  clubsById: Map<string, any>,
  bucket: string
) {
  const clubMeta = clubId ? await clubFrom(clubId, clubsById, bucket) : null;
  const imageKey = clubMeta?.imageKey ?? x?.clubImageKey ?? null;
  const imageUrl = imageKey ? await signPublicMediaUrl(bucket, imageKey) : null;

  return {
    clubName: clubMeta?.name ?? x?.clubName ?? null,
    clubImageKey: imageKey,
    clubImageUrl: imageUrl
  };
}

function normalizeLocationLabel(loc: any): string | null {
  if (!loc) return null;
  if (typeof loc === "string") return loc;
  return loc?.placeName || loc?.name || loc?.address1 || null;
}

function routeForActivity(x: any): string {
  const clubId = String(x.clubId || "");
  const t = String(x.type || "").toLowerCase();

  if (t.includes("post") && x.postId) return `/clubs/${clubId}/post/${String(x.postId)}`;
  if (t.includes("event") && x.eventId) return `/clubs/${clubId}/events/${String(x.eventId)}`;
  if ((t.includes("member") || t.includes("join")) && (x.userId || x.actorUserId)) {
    const uid = String(x.userId || x.actorUserId);
    return `/clubs/${clubId}/members/${uid}`;
  }

  return `/clubs/${clubId}`;
}

function mkId(prefix: string, parts: (string | null | undefined)[]) {
  return `${prefix}:${parts.filter(Boolean).join(":")}`;
}

function pushUniqueActor(list: HydratedActor[], actor: HydratedActor | null) {
  if (!actor?.userId) return;
  const exists = list.some((a) => String(a.userId) === String(actor.userId));
  if (!exists) list.push(actor);
}

function isOwnerBootstrapJoin(x: any) {
  const role = String(
    x?.role ??
      x?.memberRole ??
      x?.actorRole ??
      x?.newRole ??
      x?.clubRole ??
      ""
  ).toLowerCase();

  return role === "owner";
}

function isRealNewMemberActivity(type: string) {
  return (
    type === "new_member" ||
    type === "member_joined" ||
    type === "invite_accepted" ||
    type === "join_request_accepted"
  );
}

function isMemberActivity(type: string) {
  const t = String(type || "").toLowerCase();

  return (
    isRealNewMemberActivity(t) ||
    t.includes("member") ||
    t.includes("join") ||
    t.includes("joined") ||
    t.includes("invite") ||
    t.includes("accepted")
  );
}

function dedupeActivities(items: any[]) {
  const seen = new Set<string>();
  const out: any[] = [];

  for (const x of items) {
    const createdAt = x.createdAt || createdAtFromActSK(x.SK) || "";
    const day = String(createdAt).slice(0, 10);
    const type = String(x.type || "").toLowerCase();
    const clubId = String(x.clubId || "");
    const actorUserId = String(x.actorUserId || x.userId || "");
    const postId = String(x.postId || "");
    const eventId = String(x.eventId || "");

    const key = isMemberActivity(type)
      ? `member|${clubId}|${actorUserId}|${day}`
      : x.activityId ||
        `${type}|${clubId}|${actorUserId}|${postId}|${eventId}|${createdAt}`;

    if (seen.has(key)) continue;
    seen.add(key);
    out.push(x);
  }

  return out;
}

async function buildV2Cards(
  activities: any[],
  clubsById: Map<string, any>,
  usersById: Map<string, any>,
  bucket: string
): Promise<FeedCard[]> {
  const cards: FeedCard[] = [];

  const rollNewMembers = new Map<
    string,
    {
      key: string;
      clubId: string;
      day: string;
      createdAtISO: string;
      actors: HydratedActor[];
      clubName?: string | null;
      clubImageKey?: string | null;
      clubImageUrl?: string | null;
    }
  >();

  const rollEventRsvps = new Map<
    string,
    {
      key: string;
      clubId: string;
      day: string;
      createdAtISO: string;
      eventId: string;
      title: string | null;
      actors: HydratedActor[];
      clubName?: string | null;
      clubImageKey?: string | null;
      clubImageUrl?: string | null;
    }
  >();

  const rollPostReacts = new Map<
    string,
    {
      key: string;
      clubId: string;
      day: string;
      createdAtISO: string;
      postId: string;
      actors: HydratedActor[];
      clubName?: string | null;
      clubImageKey?: string | null;
      clubImageUrl?: string | null;
    }
  >();

  const pushRollups = () => {
    for (const r of rollNewMembers.values()) {
      const topActors = r.actors.slice(0, 3);
      const title = r.actors.length === 1 ? "New member joined" : `${r.actors.length} new members joined`;
      const subtitle = topActors.map((a) => a.displayName || "Someone").join(" • ");

      cards.push({
        kind: "rollup",
        id: mkId("roll:newmember", [r.clubId, r.day]),
        clubId: r.clubId,
        clubName: r.clubName ?? null,
        clubImageKey: r.clubImageKey ?? null,
        clubImageUrl: r.clubImageUrl ?? null,
        createdAtISO: r.createdAtISO,
        route: `/clubs/${r.clubId}/members`,
        rollupType: "NEW_MEMBER",
        title,
        subtitle: subtitle || null,
        actors: topActors,
        count: r.actors.length,
        entity: { kind: "member", id: null }
      });
    }

    for (const r of rollEventRsvps.values()) {
      const topActors = r.actors.slice(0, 3);
      const title = r.title ? `People are going to ${r.title}` : "New RSVPs";
      const subtitle =
        r.actors.length === 1
          ? `${topActors[0]?.displayName || "Someone"} RSVP’d`
          : `${r.actors.length} people RSVP’d`;

      cards.push({
        kind: "rollup",
        id: mkId("roll:rsvp", [r.clubId, r.eventId, r.day]),
        clubId: r.clubId,
        clubName: r.clubName ?? null,
        clubImageKey: r.clubImageKey ?? null,
        clubImageUrl: r.clubImageUrl ?? null,
        createdAtISO: r.createdAtISO,
        route: `/clubs/${r.clubId}/events/${r.eventId}`,
        rollupType: "EVENT_RSVP",
        title,
        subtitle,
        actors: topActors,
        count: r.actors.length,
        entity: { kind: "event", id: r.eventId }
      });
    }

    for (const r of rollPostReacts.values()) {
      const topActors = r.actors.slice(0, 3);
      const title = r.actors.length === 1 ? "New reaction" : `${r.actors.length} reactions`;
      const subtitle = topActors.map((a) => a.displayName || "Someone").join(" • ");

      cards.push({
        kind: "rollup",
        id: mkId("roll:react", [r.clubId, r.postId, r.day]),
        clubId: r.clubId,
        clubName: r.clubName ?? null,
        clubImageKey: r.clubImageKey ?? null,
        clubImageUrl: r.clubImageUrl ?? null,
        createdAtISO: r.createdAtISO,
        route: `/clubs/${r.clubId}/post/${r.postId}`,
        rollupType: "POST_REACTIONS",
        title,
        subtitle: subtitle || null,
        actors: topActors,
        count: r.actors.length,
        entity: { kind: "post", id: r.postId }
      });
    }
  };

  for (const x of activities) {
    const clubId = x?.clubId ? String(x.clubId) : null;
    if (!clubId) continue;
    if (String(x?.status ?? "active") === "deleted") continue;

    const createdAtISO = x.createdAt || createdAtFromActSK(x.SK) || null;
    const day = createdAtISO ? String(createdAtISO).slice(0, 10) : "unknown";
    const actor = await actorFrom(x, usersById, bucket);
    const clubFields = await resolveClubFields(clubId, x, clubsById, bucket);
    const type = String(x.type || "").toLowerCase();

    if (
      type === "post" ||
      type === "post_created" ||
      (type.includes("post") && x.postId && (x.content || x.contentSnippet))
    ) {
      const postId = String(x.postId);
      const mediaKeys = Array.isArray(x.mediaKeys) ? x.mediaKeys.filter(Boolean).map(String) : [];
      const mediaUrls = (
        await Promise.all(mediaKeys.map((k) => signPublicMediaUrl(bucket, k)))
      ).filter(Boolean) as string[];

      cards.push({
        kind: "post",
        id: x.activityId || mkId("post", [clubId, postId, createdAtISO]),
        clubId,
        clubName: clubFields.clubName,
        clubImageKey: clubFields.clubImageKey,
        clubImageUrl: clubFields.clubImageUrl,
        actor,
        createdAtISO,
        route: x.route ?? `/clubs/${clubId}/post/${postId}`,
        postId,
        content: x.content ?? x.contentSnippet ?? null,
        mediaKeys,
        mediaUrls,
        likeCount: Number(x.likeCount ?? 0),
        commentCount: Number(x.commentCount ?? 0)
      });
      continue;
    }

    if (type === "event" || type === "event_created" || (type.includes("event") && x.eventId)) {
      const eventId = String(x.eventId);
      const locLabel = normalizeLocationLabel(x.locationLabel);

      cards.push({
        kind: "event",
        id: x.activityId || mkId("event", [clubId, eventId, createdAtISO]),
        clubId,
        clubName: clubFields.clubName,
        clubImageKey: clubFields.clubImageKey,
        clubImageUrl: clubFields.clubImageUrl,
        actor,
        createdAtISO,
        route: x.route ?? `/clubs/${clubId}/events/${eventId}`,
        eventId,
        title: x.title ?? null,
        startsAtISO: x.startsAtISO ?? null,
        locationLabel: locLabel,
        rsvpCount: x.rsvpCount != null ? Number(x.rsvpCount) : null
      });
      continue;
    }

    if (isMemberActivity(type)) {
      if (isOwnerBootstrapJoin(x)) continue;

      const k = `${clubId}:${day}:NEW_MEMBER`;
      const existing = rollNewMembers.get(k);

      if (!existing) {
        const seedActors: HydratedActor[] = [];
        pushUniqueActor(seedActors, actor);

        rollNewMembers.set(k, {
          key: k,
          clubId,
          day,
          createdAtISO: createdAtISO || new Date().toISOString(),
          actors: seedActors,
          clubName: clubFields.clubName,
          clubImageKey: clubFields.clubImageKey,
          clubImageUrl: clubFields.clubImageUrl
        });
      } else {
        pushUniqueActor(existing.actors, actor);
        if (createdAtISO && isoToMs(createdAtISO) > isoToMs(existing.createdAtISO)) {
          existing.createdAtISO = createdAtISO;
        }
      }
      continue;
    }

    if (type === "event_rsvp" || type === "rsvp" || type.includes("rsvp")) {
      const eventId = x.eventId ? String(x.eventId) : null;
      if (eventId) {
        const k = `${clubId}:${eventId}:${day}:EVENT_RSVP`;
        const existing = rollEventRsvps.get(k);

        if (!existing) {
          const seedActors: HydratedActor[] = [];
          pushUniqueActor(seedActors, actor);

          rollEventRsvps.set(k, {
            key: k,
            clubId,
            day,
            createdAtISO: createdAtISO || new Date().toISOString(),
            eventId,
            title: x.title ?? null,
            actors: seedActors,
            clubName: clubFields.clubName,
            clubImageKey: clubFields.clubImageKey,
            clubImageUrl: clubFields.clubImageUrl
          });
        } else {
          pushUniqueActor(existing.actors, actor);
          existing.title = existing.title ?? x.title ?? null;
          if (createdAtISO && isoToMs(createdAtISO) > isoToMs(existing.createdAtISO)) {
            existing.createdAtISO = createdAtISO;
          }
        }
        continue;
      }
    }

    if (type === "post_liked" || type === "post_commented" || type.includes("like") || type.includes("comment")) {
      const postId = x.postId ? String(x.postId) : null;
      if (postId) {
        const k = `${clubId}:${postId}:${day}:POST_REACTIONS`;
        const existing = rollPostReacts.get(k);

        if (!existing) {
          const seedActors: HydratedActor[] = [];
          pushUniqueActor(seedActors, actor);

          rollPostReacts.set(k, {
            key: k,
            clubId,
            day,
            createdAtISO: createdAtISO || new Date().toISOString(),
            postId,
            actors: seedActors,
            clubName: clubFields.clubName,
            clubImageKey: clubFields.clubImageKey,
            clubImageUrl: clubFields.clubImageUrl
          });
        } else {
          pushUniqueActor(existing.actors, actor);
          if (createdAtISO && isoToMs(createdAtISO) > isoToMs(existing.createdAtISO)) {
            existing.createdAtISO = createdAtISO;
          }
        }
        continue;
      }
    }

    const resolvedRoute = x.route ?? routeForActivity(x);
    const isMembersRoute =
      String(x.route || "").includes("/members") ||
      String(x.entity?.kind || "").includes("member") ||
      String(resolvedRoute).includes("/members");

    if (isMembersRoute) {
      continue;
    }

    cards.push({
      kind: "rollup",
      id: x.activityId || mkId("roll:generic", [clubId, createdAtISO, type]),
      clubId,
      clubName: clubFields.clubName,
      clubImageKey: clubFields.clubImageKey,
      clubImageUrl: clubFields.clubImageUrl,
      createdAtISO,
      route: resolvedRoute,
      rollupType: "POST_REACTIONS",
      title: "New activity",
      subtitle: actor?.displayName ?? null,
      actors: actor ? [actor] : [],
      count: actor ? 1 : 0,
      entity: { kind: "member", id: actor?.userId ?? null }
    });
  }

  pushRollups();

  cards.sort((a, b) => isoToMs(b.createdAtISO) - isoToMs(a.createdAtISO));

  const seen = new Set<string>();
  const out: FeedCard[] = [];
  for (const c of cards) {
    const key = `${c.kind}:${c.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }

  return interleaveCards(out, 20);
}

function interleaveCards(cards: FeedCard[], max: number) {
  const buckets: Record<string, FeedCard[]> = { post: [], event: [], rollup: [] };
  for (const c of cards) buckets[c.kind]?.push(c);

  const out: FeedCard[] = [];
  let lastKind: string | null = null;

  while (out.length < max) {
    const order =
      lastKind === "post"
        ? ["event", "rollup", "post"]
        : lastKind === "event"
          ? ["post", "rollup", "event"]
          : ["post", "event", "rollup"];

    let picked: FeedCard | null = null;
    for (const k of order) {
      if (buckets[k]?.length) {
        picked = buckets[k].shift() || null;
        if (picked) {
          out.push(picked);
          lastKind = picked.kind;
        }
        break;
      }
    }
    if (!picked) break;
  }

  return out;
}

async function normalizeNextRun(r: any) {
  if (!r) return null;

  const gsi1 = String(r.GSI1SK || "");
  const startsAt =
    r.startAt ||
    (gsi1.includes("START#") ? gsi1.split("START#")[1]?.split("#EVENT#")[0] : null);

  const eventId = r.eventId || (gsi1.includes("#EVENT#") ? gsi1.split("#EVENT#")[1] : null);

  return {
    eventId,
    clubId: r.clubId ?? null,
    title: r.title ?? null,
    startsAt,
    locationLabel: r.locationLabel ?? null,
    distanceMiles: r.distanceMiles ?? null,
    rsvpStatus: r.status ?? "going",
    clubImageKey: null as string | null,
    clubImageUrl: null as string | null
  };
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
    const radiusMiles = clamp(Number(qs.radiusMiles ?? 30), 1, 200);

    const cur = cursor ? decodeCursor(cursor) : null;
    const watermark = cur?.createdAt || null;

    const emailLower = lower((authed as any).email);
    const bucket = process.env.UPLOAD_BUCKET;
    if (!bucket) {
      return errorJson(500, "CONFIG_ERROR", "Missing UPLOAD_BUCKET", event);
    }

    const myClubsResp = await ddb.send(
      new QueryCommand({
        TableName: process.env.CLUB_MEMBERS_TABLE!,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :sk)",
        ExpressionAttributeValues: {
          ":pk": clubMembersGsiPK(authed.userId),
          ":sk": "CLUB#",
          ":active": "active"
        },
        ExpressionAttributeNames: { "#status": "status" },
        FilterExpression: "attribute_not_exists(#status) OR #status = :active",
        ProjectionExpression: "clubId, clubName, GSI1SK, #status",
        Limit: 50
      })
    );

    const clubIds: string[] =
      (myClubsResp.Items || [])
        .map((x: any) => x.clubId || String(x.GSI1SK || "").replace("CLUB#", ""))
        .filter(Boolean);

    const nowEpoch = Math.floor(Date.now() / 1000);
    const gsi2From = rsvpGsi2SkFromEpoch(nowEpoch);

    let nextRsvp: any | null = null;

    try {
      const nextRunRespGsi2 = await ddb.send(
        new QueryCommand({
          TableName: process.env.EVENT_RSVPS_TABLE!,
          IndexName: "GSI2",
          KeyConditionExpression: "GSI2PK = :pk AND GSI2SK >= :from",
          ExpressionAttributeValues: {
            ":pk": rsvpGsi2PK(authed.userId),
            ":from": gsi2From
          },
          ScanIndexForward: true,
          Limit: 1
        })
      );

      nextRsvp = nextRunRespGsi2.Items?.[0] || null;
    } catch {
      nextRsvp = null;
    }

    if (!nextRsvp) {
      const resp = await ddb.send(
        new QueryCommand({
          TableName: process.env.EVENT_RSVPS_TABLE!,
          IndexName: "GSI1",
          KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :prefix)",
          ExpressionAttributeValues: {
            ":pk": rsvpGsiPK(authed.userId),
            ":prefix": "START#"
          },
          ScanIndexForward: true,
          Limit: 50
        })
      );

      const items = resp.Items || [];
      const futureOnly = items.filter((it: any) => {
        const startAt = it?.startAt ?? null;
        const ep = isoToEpochSeconds(startAt);
        return ep != null && ep >= nowEpoch;
      });

      futureOnly.sort((a: any, b: any) => {
        const ea = isoToEpochSeconds(a?.startAt ?? null) ?? 0;
        const eb = isoToEpochSeconds(b?.startAt ?? null) ?? 0;
        return ea - eb;
      });

      nextRsvp = futureOnly[0] || null;
    }

    const invitesResp = emailLower
      ? await ddb.send(
          new QueryCommand({
            TableName: process.env.CLUB_INVITES_TABLE!,
            IndexName: "GSI1",
            KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :sk)",
            ExpressionAttributeValues: {
              ":pk": inviteEmailGsiPK(emailLower),
              ":sk": "CREATED#"
            },
            ScanIndexForward: false,
            Limit: 10
          })
        )
      : { Items: [] as any[] };

    const invitesRaw = (invitesResp.Items || []).filter(
      (i: any) => (i.status || "pending") === "pending"
    );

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
              ":sk": "ACT#"
            },
            ScanIndexForward: false,
            Limit: perClub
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

    merged = merged.filter((x: any) => x?.isDeleted !== true);
    const mergedActiveOnly = merged.filter((x: any) => String(x?.status ?? "active") !== "deleted");
    const mergedActiveDeduped = dedupeActivities(mergedActiveOnly);

    const rawItems = mergedActiveDeduped.slice(0, limit);

    const last = rawItems[rawItems.length - 1];
    const lastCreatedAt = last ? (last.createdAt || createdAtFromActSK(last.SK)) : null;
    const nextCursor = lastCreatedAt ? encodeCursor({ createdAt: lastCreatedAt }) : null;

    const inviteClubIds = invitesRaw.map((i: any) => String(i.clubId || "").trim()).filter(Boolean);
    console.log("inviteClubIds", inviteClubIds);
    const feedClubIds = rawItems.map((x: any) => String(x.clubId || "").trim()).filter(Boolean);
    const nextRunClubId = nextRsvp?.clubId ? String(nextRsvp.clubId) : null;

    const clubsToHydrate = [
      ...clubIds,
      ...inviteClubIds,
      ...feedClubIds,
      ...(nextRunClubId ? [nextRunClubId] : [])
    ];

    const clubsById = await batchGetClubsById(clubsToHydrate);

    console.log("clubsById keys", Array.from(clubsById.keys()));

    for (const [id, club] of clubsById.entries()) {
      const status = club?.status ?? "active";
      const ds = club?.deleteStatus ?? null;
      if (status !== "active" || ds === "pending_delete") {
        clubsById.delete(id);
      }
    }

    const allowedClubIds = new Set(Array.from(clubsById.keys()));

    const rawItemsFiltered = dedupeActivities(
      rawItems.filter((x: any) => {
        const cid = String(x?.clubId ?? "").trim();
        return cid && allowedClubIds.has(cid) && String(x?.status ?? "active") !== "deleted";
      })
    );

    const actorIds = rawItemsFiltered
      .map((x: any) => x.actorUserId || x.userId || null)
      .filter(Boolean)
      .map(String);

    const usersById = actorIds.length
      ? await batchGetUsersById(actorIds)
      : new Map<string, any>();

    const nextRun = await normalizeNextRun(nextRsvp);

    if (nextRun?.clubId) {
      const c = clubsById.get(String(nextRun.clubId));
      (nextRun as any).clubImageKey = c?.imageKey ?? null;
      (nextRun as any).clubImageUrl = await signPublicMediaUrl(bucket, c?.imageKey);
    }

   const invites = await Promise.all(
  invitesRaw.map(async (i: any) => {
    const clubId = String(
      i.clubId || (i.PK ? String(i.PK).replace("CLUB#", "") : "")
    ).trim();

    const imageKey = i.clubImageKey ?? null;

    console.log("invite direct", {
      inviteId: i.inviteId,
      clubId,
      clubName: i.clubName,
      homeCity: i.homeCity,
      imageKey: i.clubImageKey,
      status: i.status
    });

    return {
      inviteId: i.inviteId || (i.SK ? String(i.SK).replace("INVITE#", "") : null),
      clubId: clubId || null,
      clubName: i.clubName ?? null,
      homeCity: i.homeCity ?? null,
      role: i.role ?? "member",
      imageKey,
      imageUrl: imageKey ? await signPublicMediaUrl(bucket, imageKey) : null,
      route: clubId ? `/clubs/${clubId}` : "/invites"
    };
  })
);

    const cards = await buildV2Cards(rawItemsFiltered, clubsById, usersById, bucket);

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
        feed: { cards, nextCursor },
        suggestedClubs
      },
      event
    );
  } catch (err) {
    console.error("getHome v2 error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to load home", event);
  }
};