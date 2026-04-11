import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { clubPK, savedPK, savedPointerSK, savedListSK } from "../../../../shared/src/db/keys";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { json, notFound, errorJson } from "../../../../src/middleware/http";
import { nowISO } from "../../../../src/utils/now";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;

    const clubRes = await ddb.send(
      new GetCommand({
        TableName: process.env.CLUBS_TABLE!,
        Key: { PK: clubPK(clubId) }
      })
    );

    const club = clubRes.Item as any;
    if (!club) return notFound("Club not found", event);

    const savedAt = nowISO();
    const pk = savedPK(authed.userId);
    const pointerSk = savedPointerSK(clubId);
    const listSk = savedListSK(savedAt, clubId);

    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: process.env.SAVED_CLUBS_TABLE!,
              Item: {
                PK: pk,
                SK: pointerSk,
                clubId,
                savedAt,
                listSK: listSk
              },
              ConditionExpression: "attribute_not_exists(PK) AND attribute_not_exists(SK)"
            },
          },

          {
            Put: {
              TableName: process.env.SAVED_CLUBS_TABLE!,
              Item: {
                PK: pk,
                SK: listSk,
                clubId,
                savedAt,

                clubName: club.name ?? null,
                homeCity: club.homeCity ?? null,
                state: club.state ?? null,

                imageUrl: club.imageUrl ?? null,
                imageKey: club.imageKey ?? null,

                tagline: club.tagline ?? null,
                memberCount: club.memberCount ?? 0
              }
            }
          }
        ]
      })
    );

    return json(200, { ok: true, clubId, savedAt }, event);
  } catch (err: any) {
    if (err?.name === "TransactionCanceledException") {
      return json(200, { ok: true, alreadySaved: true }, event);
    }
    console.error("saveClub error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to save club", event);
  }
};
