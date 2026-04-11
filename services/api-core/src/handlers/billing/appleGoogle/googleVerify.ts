// src/handlers/billing/googleVerify.ts
import { requireAuth } from "../../../../../src/middleware/requireAuth";
import { requireActiveUser } from "../../../../../src/middleware/requireActiveUser";
import { errorJson } from "../../../../../src/middleware/http";

export const handler = async (event: any) => {
  const authed = requireAuth(event);
  if ((authed as any).statusCode) return authed;

  const active = await requireActiveUser(event, authed.userId);
  if ((active as any).statusCode) return active;

  return errorJson(
    400,
    "NOT_IMPLEMENTED",
    "googleVerify is not used when RevenueCat is enabled. Use /me/subscription/verify or rely on RevenueCat webhooks.",
    event
  );
};
