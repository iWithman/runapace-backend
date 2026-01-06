import { z } from "zod";

export const patchMeSchema = z.object({
  displayName: z.string().min(1).max(60).optional(),
  avatarKey: z.string().max(500).optional(),
  about: z.string().max(500).nullable().optional(),
  pace: z.string().max(40).nullable().optional(),
  runTypes: z.array(z.string().min(1).max(30)).max(20).nullable().optional(),
  availability: z.array(z.string().min(1).max(40)).max(20).nullable().optional(),
  homeCity: z.string().max(120).nullable().optional(),
  showEmail: z.boolean().optional(),
  showPhoneNumber: z.boolean().optional()
});
