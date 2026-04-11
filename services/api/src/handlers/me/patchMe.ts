import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../../../shared/src/db/dynamo";
import { userPK } from "../../../../shared/src/db/keys";
import { requireAuth } from "../../../../src/middleware/requireAuth";
import { json, notFound } from "../../../../src/middleware/http";
import { validateBody } from "../../../../src/middleware/validate";
import { patchMeSchema } from "../../../../src/schemas/me.schema";
import { nowISO } from "../../../../src/utils/now";
import { syncMemberIndexesAcrossClubs } from "../../../../src/services/syncMemberIndexesAcrossClubs";
import { requireActiveUser } from "../../../../src/middleware/requireActiveUser";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  const body = await validateBody(event, patchMeSchema);
  if ((body as any).statusCode) return body;

  const existingRes = await ddb.send(
    new GetCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(authed.userId) }
    })
  );
  const existing = existingRes.Item as any | undefined;
  if (!existing) return notFound("User not found", event);

  const updatedAt = nowISO();
  const expr: string[] = ["#updatedAt = :updatedAt"];
  const names: any = { "#updatedAt": "updatedAt" };
  const values: any = { ":updatedAt": updatedAt };

  const setField = (k: string, v: any) => {
    names[`#${k}`] = k;
    values[`:${k}`] = v;
    expr.push(`#${k} = :${k}`);
  };

  if (body.displayName !== undefined) setField("displayName", body.displayName);
  if (body.avatarKey !== undefined) setField("avatarKey", body.avatarKey);
  if (body.about !== undefined) setField("about", body.about);
  if (body.pace !== undefined) setField("pace", body.pace);
  if (body.runTypes !== undefined) setField("runTypes", body.runTypes);
  if (body.availability !== undefined) setField("availability", body.availability);
  if (body.homeCity !== undefined) setField("homeCity", body.homeCity);
  if (body.showEmail !== undefined) setField("showEmail", body.showEmail);
  if (body.showPhoneNumber !== undefined) setField("showPhoneNumber", body.showPhoneNumber);

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.USERS_TABLE!,
      Key: { PK: userPK(authed.userId) },
      UpdateExpression: `SET ${expr.join(", ")}`,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ConditionExpression: "attribute_exists(PK)"
    })
  );

  const displayNameChanged =
    body.displayName !== undefined && body.displayName !== (existing?.displayName ?? null);

  const homeCityChanged =
    body.homeCity !== undefined && body.homeCity !== (existing?.homeCity ?? null);

  if (displayNameChanged || homeCityChanged) {
    try {
      await syncMemberIndexesAcrossClubs({
        userId: authed.userId,
        displayName: body.displayName !== undefined ? body.displayName : (existing?.displayName ?? null),
        homeCity: body.homeCity !== undefined ? body.homeCity : (existing?.homeCity ?? null)
      });
    } catch (e) {
      console.error("syncMemberIndexesAcrossClubs failed:", e);
      // don’t fail the PATCH
    }
  }

  return json(200, { ok: true }, event);
};
