import { BatchGetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { forbidden, json, errorJson } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";
import { requirePermission } from "../../../../src/services/authzService";
import { checkinPK, clubMembersPK, clubMembersSK } from "../../../../shared/src/db/keys";
import { lookupEventById } from "../../../../shared/src/services/eventLookup";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;
    const eventId = event.pathParameters?.eventId as string;
    if (!clubId || !eventId) {
      return errorJson(400, "BAD_REQUEST", "Missing clubId/eventId", event);
    }

    const authz = await requirePermission(clubId, authed.userId, "edit");
    if (!authz.ok) return forbidden("Requires owner/admin/editor", event);

    const existing = await lookupEventById(clubId, eventId);
    if (!existing) return errorJson(404, "NOT_FOUND", "Event not found", event);

    const res = await ddb.send(
      new QueryCommand({
        TableName: process.env.EVENT_CHECKINS_TABLE!,
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: { ":pk": checkinPK(eventId) }
      })
    );

    const checkins = (res.Items ?? []) as any[];
    const userIds = Array.from(new Set(checkins.map((c) => String(c.userId || "").trim()).filter(Boolean)));

    const keys = userIds.map((userId) => ({
      PK: clubMembersPK(clubId),
      SK: clubMembersSK(userId)
    }));

    const memberMap = new Map<string, any>();

    if (keys.length) {
      for (let i = 0; i < keys.length; i += 100) {
        const chunk = keys.slice(i, i + 100);

        const bg = await ddb.send(
          new BatchGetCommand({
            RequestItems: {
              [process.env.CLUB_MEMBERS_TABLE!]: {
                Keys: chunk
              }
            }
          })
        );

        const got = (bg.Responses?.[process.env.CLUB_MEMBERS_TABLE!] ?? []) as any[];
        for (const m of got) {
          memberMap.set(String(m.userId), m);
        }
      }
    }

    const items = checkins
      .map((c) => {
        const userId = String(c.userId ?? "");
        const m = memberMap.get(userId);

        return {
          userId,
          displayName: m?.displayName ?? null,
          bibId: m?.bibId ?? null,
          joinedAt: m?.joinedAt ?? null,
          role: m?.role ?? null,
          avatarKey: m?.avatarKey ?? null,
          avatarUrl: m?.avatarUrl ?? null,
          checkedInAt: c?.checkedInAt ?? null,
          method: c?.method ?? null,
          distanceM: c?.distanceM ?? null,
          route: `/members/${userId}`
        };
      })
      .sort((a, b) => String(a.displayName ?? "").localeCompare(String(b.displayName ?? "")));

    return json(200, { items }, event);
  } catch (err) {
    console.error("listEventCheckins error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to list check-ins", event);
  }
};
