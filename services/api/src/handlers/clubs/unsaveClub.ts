import { GetCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { savedPK, savedPointerSK } from "../../../../shared/src/db/keys";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { json, errorJson } from "../../../../src/middleware/http";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const active = await requireActiveUser(event, authed.userId);
    if ((active as any).statusCode) return active;

    const clubId = event.pathParameters?.clubId as string;

    const pk = savedPK(authed.userId);
    const pointerSk = savedPointerSK(clubId);

    const pointerRes = await ddb.send(
      new GetCommand({
        TableName: process.env.SAVED_CLUBS_TABLE!,
        Key: { PK: pk, SK: pointerSk }
      })
    );

    const pointer = pointerRes.Item as any;

    if (!pointer?.listSK) return json(200, { ok: true, notSaved: true }, event);

    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Delete: {
              TableName: process.env.SAVED_CLUBS_TABLE!,
              Key: { PK: pk, SK: pointerSk }
            }
          },
          {
            Delete: {
              TableName: process.env.SAVED_CLUBS_TABLE!,
              Key: { PK: pk, SK: pointer.listSK }
            }
          }
        ]
      })
    );

    return json(200, { ok: true }, event);
  } catch (err) {
    console.error("unsaveClub error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to unsave club", event);
  }
};
