import { Role } from '../../../shared/src/services/authzService';

export function canManageClub(role: Role | null | undefined) {
  return role === "owner" || role === "admin";
}

export function canModerateClub(role: Role | null | undefined) {
  return role === "owner" || role === "admin" || role === "moderator";
}

export function canEditClub(role: Role | null | undefined) {
  return role === "owner" || role === "admin" || role === "editor";
}
