import { unauthorized } from "./http";

export type Authed = { userId: string; email?: string; phoneNumber?: string; cognitoUsername: string; };

export const requireAuth = (event: any): Authed | ReturnType<typeof unauthorized> => {
  const claims = event?.requestContext?.authorizer?.jwt?.claims;
  const userId = claims?.sub;
  if (!userId) return unauthorized("Missing auth context", event);

  const email = claims?.email ?? undefined;
  const phoneNumber = claims?.phone_number ?? undefined;

  const cognitoUsername =
    claims?.["cognito:username"] || claims?.username || userId;

  return { userId, email, phoneNumber, cognitoUsername };
};
