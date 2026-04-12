import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { nanoid } from "nanoid";
import { ddb } from "@runapace/shared/db/dynamo";
import { clubFeedPK } from "@runapace/shared/db/keys";

export type ClubFeedType =
  | "POST_CREATED"
  | "EVENT_CREATED"
  | "EVENT_RSVP"
  | "EVENT_UNRSVP"
  | "NEW_MEMBER"
  | "INVITE_SENT"
  | "INVITE_ACCEPTED"
  | "POST_LIKED"
  | "POST_COMMENTED";


export async function putClubActivity(input: any) {
  const activityId = nanoid();
  const SK = `ACT#${input.createdAtISO}#${activityId}`;

  await ddb.send(
    new PutCommand({
      TableName: process.env.CLUB_FEED_TABLE!,
      Item: {
        PK: clubFeedPK(input.clubId),
        SK,

        entityType: "clubActivity",
        activityId,

        clubId: input.clubId,
        clubName: input.clubName ?? null,
        clubImageKey: input.clubImageKey ?? null,
        clubImageUrl: input.clubImageUrl ?? null,

        type: input.type,
        createdAt: input.createdAtISO,

        actorUserId: input.actorUserId ?? null,
        actorDisplayName: input.actorDisplayName ?? null,
        actorAvatarKey: input.actorAvatarKey ?? null,
        actorAvatarUrl: input.actorAvatarUrl ?? null,

        postId: input.postId ?? null,
        content: input.content ?? null,
        mediaKeys: Array.isArray(input.mediaKeys) ? input.mediaKeys : [],
        likeCount: Number(input.likeCount ?? 0),
        commentCount: Number(input.commentCount ?? 0),

        eventId: input.eventId ?? null,
        title: input.title ?? null,
        startsAtISO: input.startsAtISO ?? null,
        locationLabel: input.locationLabel ?? null,
        route: input.route ?? null,
        metadata: input.metadata ?? null,
      }
    })
  );

  return { activityId, activitySK: SK };
}

function safeString(v: any): string | null {
  const s = String(v ?? "").trim();
  return s ? s : null;
}

function safeSnippet(v: any, max = 180): string | null {
  const s = String(v ?? "").trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

function safeKeys(v: any): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x ?? "").trim()).filter(Boolean);
}

function locationToLabel(loc: any): string | null {
  if (!loc) return null;
  if (typeof loc === "string") return safeString(loc);
  return safeString(loc.placeName || loc.name || loc.address1 || loc.city || null);
}

function fallbackRoute(input: PutClubActivityInput): string | null {
  const clubId = safeString(input.clubId);
  if (!clubId) return null;

  if (input.postId) return `/clubs/${clubId}/post/${input.postId}`;
  if (input.eventId) return `/clubs/${clubId}/events/${input.eventId}`;

  if (input.type === "NEW_MEMBER") return `/clubs/${clubId}/members`;
  if (input.type === "INVITE_SENT" || input.type === "INVITE_ACCEPTED") return `/clubs/${clubId}/members`;

  return `/clubs/${clubId}`;
}



export async function putClubActivityLegacy(input: {
  clubId: string;
  clubName?: string | null;

  type: "post" | "event" | "NEW_MEMBER";
  createdAtISO: string;

  actorUserId?: string | null;
  actorDisplayName?: string | null;
  actorAvatarUrl?: string | null;

  postId?: string | null;
  content?: string | null;
  likeCount?: number;
  commentCount?: number;

  eventId?: string | null;
  title?: string | null;
  startsAtISO?: string | null;
  locationLabel?: any;
}) {
  const mapped: ClubFeedType =
    input.type === "post"
      ? "POST_CREATED"
      : input.type === "event"
      ? "EVENT_CREATED"
      : "NEW_MEMBER";

  return putClubActivity({
    clubId: input.clubId,
    clubName: input.clubName ?? null,
    type: mapped,
    createdAtISO: input.createdAtISO,
    actorUserId: input.actorUserId ?? null,
    actorDisplayName: input.actorDisplayName ?? null,
    actorAvatarUrl: input.actorAvatarUrl ?? null,
    postId: input.postId ?? null,
    content: input.content ?? null,
    likeCount: input.likeCount ?? 0,
    commentCount: input.commentCount ?? 0,
    eventId: input.eventId ?? null,
    title: input.title ?? null,
    startsAtISO: input.startsAtISO ?? null,
    locationLabel: input.locationLabel ?? null
  });
}
