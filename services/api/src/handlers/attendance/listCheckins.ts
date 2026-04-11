import { QueryCommand, BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { errorJson, json } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { requireClubAdminOrOwner } from "../../../../src/middleware/requireClubAdmin";
import { lookupEventById } from "../../../../shared/src/services/eventLookup";
import { attendancePK, clubMembersPK, clubMembersSK } from "../../../../shared/src/db/keys";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event?.pathParameters?.clubId as string;
    const eventId = event?.pathParameters?.eventId as string;
    if (!clubId || !eventId) {
      return errorJson(400, "BAD_REQUEST", "Missing clubId/eventId", event);
    }

    const guard = await requireClubAdminOrOwner(clubId, authed.userId, event);
    if (guard) return guard;

    const ev = await lookupEventById(clubId, eventId);
    if (!ev) return errorJson(404, "NOT_FOUND", "Event not found", event);

    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.EVENT_ATTENDANCE_TABLE!,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: { ":pk": attendancePK(eventId) }
      })
    );

    const rows = (res.Items ?? []) as any[];
    if (!rows.length) return json(200, { clubId, eventId, items: [] }, event);

    const userIds = rows.map((r) => String(r.userId ?? "").trim() || String(r.SK ?? "").replace("USER#", ""));
    const keys = userIds.map((userId) => ({
      PK: clubMembersPK(clubId),
      SK: clubMembersSK(userId)
    }));

    const batchRes = await ddb.send(
      new BatchGetCommand({
        RequestItems: {
          [process.env.CLUB_MEMBERS_TABLE!]: { Keys: keys }
        }
      })
    );

    const members = (batchRes.Responses?.[process.env.CLUB_MEMBERS_TABLE!] ?? []) as any[];
    const byUserId = new Map<string, any>();
    for (const m of members) byUserId.set(String(m.userId), m);

    const items = rows
      .map((r) => {
        const userId = String(r.userId ?? "").trim() || String(r.SK ?? "").replace("USER#", "");
        const m = byUserId.get(userId);

        return {
          userId,
          displayName: m?.displayName ?? null,
          bibId: m?.bibId ?? null,
          joinedAt: m?.joinedAt ?? null,
          role: m?.role ?? null,
          avatarKey: m?.avatarKey ?? null,
          avatarUrl: m?.avatarUrl ?? null,
          checkedInAt: r?.checkedInAt ?? null,
          method: r?.method ?? null,
          distanceM: r?.distanceM ?? null,
          route: `/users/${userId}`
        };
      }).sort((a, b) => String(b.checkedInAt ?? "").localeCompare(String(a.checkedInAt ?? "")));

    return json(200, { clubId, eventId, items }, event);
  } catch (err) {
    console.error("listCheckins error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to list check-ins", event);
  }
};
