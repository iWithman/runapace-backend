import { unauthorized } from "./http";

export type Authed = { userId: string; email?: string; phoneNumber?: string };

export const requireAuth = (event: any): Authed | ReturnType<typeof unauthorized> => {
  const claims = event?.requestContext?.authorizer?.jwt?.claims;
  const userId = claims?.sub;
  if (!userId) return unauthorized("Missing auth context", event);

  const email = claims?.email || claims?.["cognito:username"];
  const phoneNumber = claims?.phone_number;

  return { userId, email, phoneNumber };
};
