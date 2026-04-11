import { z } from "zod";

export const createInviteSchema = z.object({
  email: z.email().max(200),
  role: z.enum(["admin", "editor", "moderator", "member"]).default("member"),
});
