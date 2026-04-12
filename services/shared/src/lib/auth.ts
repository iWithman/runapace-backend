type Claims = Record<string, any>;

export function getClaims(event: any): Claims {
  return (
    event?.requestContext?.authorizer?.jwt?.claims ??
    event?.requestContext?.authorizer?.claims ??
    {}
  );
}

export function getUserId(event: any): string | null {
  const claims = getClaims(event);
  return claims?.sub ?? claims?.["cognito:username"] ?? null;
}

export function isAdmin(event: any): boolean {
  const claims = getClaims(event);
  const groups = claims?.["cognito:groups"] ?? claims?.groups ?? [];

  if (Array.isArray(groups)) {
    return groups.map((g) => String(g).toLowerCase()).includes("admins");
  }

  if (typeof groups === "string") {
    return groups
      .split(",")
      .map((x) => x.trim().toLowerCase())
      .includes("admins");
  }

  const role = claims?.["custom:role"] ?? claims?.role ?? "";
  if (typeof role === "string") {
    const v = role.trim().toLowerCase();
    return v === "admins" || v === "admin";
  }

  return false;
}