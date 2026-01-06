import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { nanoid } from "nanoid";
import { ddb } from "../../db/dynamo";
import { eventPK, eventSK } from "../../db/keys";
import { requireAuth } from "../../middleware/requireAuth";
import { forbidden, json } from "../../middleware/http";
import { validateBody } from "../../middleware/validate";
import { createEventSchema } from "../../schemas/event.schema";
import { requireRole } from "../../services/authzService";
import { nowISO } from "../../utils/now";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const clubId = event.pathParameters?.clubId as string;

  const authz = await requireRole(clubId, authed.userId, ["owner", "admin", "editor"]);
  if (!authz.ok) return forbidden("Requires owner/admin/editor", event);

  const body = await validateBody(event, createEventSchema);
  if ((body as any).statusCode) return body;

  const eventId = nanoid();
  const createdAt = nowISO();

  const item = {
    PK: eventPK(clubId),
    SK: eventSK(body.startAt, eventId),
    clubId,
    eventId,
    title: body.title,
    startAt: body.startAt,
    location: body.location ?? null,
    description: body.description ?? null,
    createdByUserId: authed.userId,
    rsvpCount: 0,
    createdAt,
    updatedAt: createdAt
  };

  await ddb.send(new PutCommand({ TableName: process.env.EVENTS_TABLE!, Item: item }));

  return json(201, { eventId }, event);
};
