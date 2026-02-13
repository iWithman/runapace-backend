import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { nanoid } from "nanoid";
import { ddb } from "../db/dynamo";
import { clubFeedPK } from "../db/keys";

export async function putClubActivity(input: {
  clubId: string;
  clubName?: string | null;

  type: "post" | "event" | "NEW_MEMBER";
  createdAtISO: string;

  actorUserId?: string | null;
  actorDisplayName?: string | null;
  actorAvatarUrl?: string | null;

  // post
  postId?: string | null;
  contentSnippet?: string | null;
  likeCount?: number;
  commentCount?: number;

  // event
  eventId?: string | null;
  title?: string | null;
  startsAtISO?: string | null;
  locationLabel?: string | null;
}) {
  const activityId = nanoid();

  await ddb.send(
    new PutCommand({
      TableName: process.env.CLUB_FEED_TABLE!,
      Item: {
        PK: clubFeedPK(input.clubId),
        SK: `ACT#${input.createdAtISO}#${activityId}`,

        entityType: "clubActivity",
        activityId,

        clubId: input.clubId,
        clubName: input.clubName ?? null,
        type: input.type,
        createdAt: input.createdAtISO,

        actorUserId: input.actorUserId ?? null,
        actorDisplayName: input.actorDisplayName ?? null,
        actorAvatarUrl: input.actorAvatarUrl ?? null,

        postId: input.postId ?? null,
        contentSnippet: input.contentSnippet ?? null,
        likeCount: input.likeCount ?? 0,
        commentCount: input.commentCount ?? 0,

        eventId: input.eventId ?? null,
        title: input.title ?? null,
        startsAtISO: input.startsAtISO ?? null,
        locationLabel: input.locationLabel ?? null
      }
    })
  );
}
