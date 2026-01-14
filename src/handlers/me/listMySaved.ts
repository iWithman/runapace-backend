import { QueryCommand, BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { json, errorJson } from "../../middleware/http";
import { savedPK, clubPK } from "../../db/keys";
import { decodeCursor, encodeCursor, parseLimit } from "../../utils/cursor";
import { chunk } from "../../utils/batch";
import { requireActiveUser } from "../../middleware/requireActiveUser";

function parseClubIdFromSavedSk(sk: string) {
  // "CLUB#<clubId>"
  return sk?.startsWith("CLUB#") ? sk.slice("CLUB#".length) : sk;
}

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

    const limit = parseLimit(event?.queryStringParameters?.limit, 20, 50);
    const cursor = decodeCursor(event?.queryStringParameters?.cursor);

    const q = await ddb.send(
      new QueryCommand({
        TableName: process.env.SAVED_CLUBS_TABLE!,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: {
          ":pk": savedPK(authed.userId),
        },
        Limit: limit,
        ExclusiveStartKey: cursor,
      })
    );

    const saved = (q.Items ?? []) as any[];

    const clubIds = saved
      .map((s) => parseClubIdFromSavedSk(s.SK))
      .filter(Boolean);

    const clubMap = new Map<string, any>();

    for (const group of chunk(clubIds, 100)) {
      const res = await ddb.send(
        new BatchGetCommand({
          RequestItems: {
            [process.env.CLUBS_TABLE!]: {
              Keys: group.map((clubId) => ({ PK: clubPK(clubId) })),
            },
          },
        })
      );
      const clubs = (res.Responses?.[process.env.CLUBS_TABLE!] ?? []) as any[];
      for (const c of clubs) clubMap.set(c.clubId || c.PK?.replace("CLUB#", ""), c);
    }

    const items = clubIds.map((clubId) => {
      const club = clubMap.get(clubId) || {};
      return {
        clubId,
        name: club.name ?? null,
        city: club.city ?? null,
        imageUrl: club.imageUrl ?? null,
        imageKey: club.imageKey ?? null,
        memberCount: club.memberCount ?? 0,
        savedAt: saved.find((s) => parseClubIdFromSavedSk(s.SK) === clubId)?.savedAt ?? null,
      };
    });

    return json(
      200,
      {
        items,
        nextCursor: encodeCursor(q.LastEvaluatedKey),
      },
      event
    );
  } catch (err) {
    console.error("listMySaved error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to list saved clubs", event);
  }
};
