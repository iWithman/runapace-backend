import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../db/dynamo";
import { clubMembersPK, clubMembersSK } from "../db/keys";

export type Role = "owner" | "admin" | "editor" | "moderator" | "member" | "none";

export const getMembership = async (clubId: string, userId: string) => {
  const res = await ddb.send(
    new GetCommand({
      TableName: process.env.CLUB_MEMBERS_TABLE!,
      Key: { PK: clubMembersPK(clubId), SK: clubMembersSK(userId) },
    })
  );
  return res.Item as any | undefined;
};

function isActiveMembership(m: any | undefined) {
  return !!m && ((m.status ?? "active") === "active");
}

export const getUserRole = async (clubId: string, userId: string): Promise<Role> => {
  const m = await getMembership(clubId, userId);

  if (!isActiveMembership(m)) return "none";

  return (m?.role as Role) || "none";
};

export const isMember = (role: Role) => role !== "none";

export const canManageClub = (role: Role) => role === "owner" || role === "admin";

export const canEditClub = (role: Role) =>
  role === "owner" || role === "admin" || role === "editor";

export const canModerateClub = (role: Role) =>
  role === "owner" || role === "admin" || role === "moderator";

export const canPost = (role: Role, member: boolean, allowMemberPosts: boolean) => {
  if (canManageClub(role) || role === "editor" || role === "moderator") return true;
  return member && role === "member" && allowMemberPosts;
};

export const requireRole = async (clubId: string, userId: string, allowed: Role[]) => {
  const role = await getUserRole(clubId, userId);
  return allowed.includes(role) ? { ok: true, role } : { ok: false as const, role };
};

export const requirePermission = async (
  clubId: string,
  userId: string,
  permission: "manage" | "edit" | "moderate"
) => {
  const role = await getUserRole(clubId, userId);

  const ok =
    permission === "manage"
      ? canManageClub(role)
      : permission === "edit"
      ? canEditClub(role)
      : canModerateClub(role);

  return ok ? { ok: true, role } : { ok: false as const, role };
};