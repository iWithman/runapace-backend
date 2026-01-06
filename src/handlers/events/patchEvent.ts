import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../../db/dynamo";
import { requireAuth } from "../../middleware/requireAuth";
import { forbidden, json, notFound } from "../../middleware/http";
import { validateBody } from "../../middleware/validate";
import { patchEventSchema } from "../../schemas/event.schema";
import { requireRole } from "../../services/authzService";
import { lookupEventById } from "../../services/eventLookup";
import { nowISO } from "../../utils/now";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const clubId = event.pathParameters?.clubId as string;
  const eventId = event.pathParameters?.eventId as string;

  const authz = await requireRole(clubId, authed.userId, ["owner", "admin", "editor"]);
  if (!authz.ok) return forbidden("Requires owner/admin/editor", event);

  const body = await validateBody(event, patchEventSchema);
  if ((body as any).statusCode) return body;

  const existing = await lookupEventById(clubId, eventId);
  if (!existing) return notFound("Event not found", event);

  const updatedAt = nowISO();
  const sets: string[] = ["#updatedAt = :updatedAt"];
  const names: any = { "#updatedAt": "updatedAt" };
  const values: any = { ":updatedAt": updatedAt };

  const setField = (k: string, v: any) => {
    names[`#${k}`] = k;
    values[`:${k}`] = v;
    sets.push(`#${k} = :${k}`);
  };

  if (body.title !== undefined) setField("title", body.title);
  if (body.startAt !== undefined) setField("startAt", body.startAt);
  if (body.location !== undefined) setField("location", body.location);
  if (body.description !== undefined) setField("description", body.description);

  await ddb.send(
    new UpdateCommand({
      TableName: process.env.EVENTS_TABLE!,
      Key: { PK: existing.PK, SK: existing.SK },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ConditionExpression: "attribute_exists(PK)"
    })
  );

  return json(200, { ok: true }, event);
};
