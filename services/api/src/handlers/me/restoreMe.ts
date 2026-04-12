import { requireAuth } from "@runapace/shared/middleware/requireAuth";
import { json, errorJson } from "@runapace/shared/middleware/http";
import { nowISO } from "@runapace/shared/utils/now";
import { restorePendingDeleteUser } from "@runapace/shared/services/accountRestoreService";

export const handler = async (event: any) => {
  try {
    const authed = requireAuth(event);
    if ((authed as any).statusCode) return authed;

    const now = nowISO();

    const result = await restorePendingDeleteUser({
      userId: authed.userId,
      now,
    });

    if (!result.restored) {
      if (result.reason === "expired") {
        return errorJson(409, "RESTORE_NOT_AVAILABLE", "Account cannot be restored.", event);
      }
      if (result.reason === "not_pending") {
        return json(200, { ok: true, alreadyActive: true }, event);
      }
      return errorJson(404, "NOT_FOUND", "User not found.", event);
    }

    return json(200, { ok: true }, event);
  } catch (err: any) {
    console.error("restoreMe error:", err);
    return errorJson(500, "INTERNAL_ERROR", "Failed to restore account", event);
  }
};