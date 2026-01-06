import { DeleteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { savedPK, savedSK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { json } from "../../middleware/http";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const clubId = event.pathParameters?.clubId as string;

  await ddb.send(
    new DeleteCommand({
      TableName: process.env.SAVED_CLUBS_TABLE!,
      Key: { PK: savedPK(authed.userId), SK: savedSK(clubId) }
    })
  );

  return json(200, { ok: true }, event);
};
