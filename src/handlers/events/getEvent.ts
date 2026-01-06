import { requireAuth } from "../../middleware/requireAuth";
import { forbidden, json, notFound } from "../../middleware/http";
import { getUserRole } from "../../services/authzService";
import { lookupEventById } from "../../services/eventLookup";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const clubId = event.pathParameters?.clubId as string;
  const eventId = event.pathParameters?.eventId as string;

  const role = await getUserRole(clubId, authed.userId);
  if (role === "none") return forbidden("Members only", event);

  const item = await lookupEventById(clubId, eventId);
  if (!item) return notFound("Event not found", event);

  return json(200, item, event);
};
