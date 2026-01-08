type Claims = Record<string, any>;

export function getClaims(event: any): Claims {
  return event?.requestContext?.authorizer?.jwt?.claims ?? {};
}

export function getUserId(event: any): string | null {
  const claims = getClaims(event);
  return claims?.sub ?? null;
}

// You likely already have roles. If not, wire this to whatever you use.
// For now: treat claim "custom:role=admin" OR "role=admin" as admin.
export function isAdmin(event: any): boolean {
  const claims = getClaims(event);
  const role =
    claims?.["custom:role"] ??
    claims?.role ??
    claims?.["cognito:groups"] ??
    "";

  if (Array.isArray(role)) return role.includes("admin");
  if (typeof role === "string") return role.includes("admin");
  return false;
}
