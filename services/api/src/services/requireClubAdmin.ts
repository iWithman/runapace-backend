import { forbidden } from "../middleware/http";
import { getUserRole } from "./authzService";

export async function requireClubAdminOrOwner(
  clubId: string,
  userId: string,
  event: any
) {
  const role = await getUserRole(clubId, userId);
  if (role !== "owner" && role !== "admin") {
    return forbidden("Admins only", event);
  }
  return null;
}
