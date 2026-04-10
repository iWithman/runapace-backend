import { z } from "zod";

export const patchMeSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(1)
    .max(60)
    // must start with a letter; then letters/numbers/spaces/.-' allowed
    .regex(/^\p{L}[\p{L}\p{N} .'-]*$/u, "Display name must start with a letter")
    .optional(),

  avatarKey: z.string().max(500).optional(),
  avatarUrl: z.string().max(500).nullable().optional(),
  about: z.string().max(500).nullable().optional(),
  pace: z.string().max(40).nullable().optional(),
  runTypes: z.array(z.string().min(1).max(30)).max(20).nullable().optional(),
  availability: z.array(z.string().min(1).max(40)).max(20).nullable().optional(),
  homeCity: z.string().max(120).nullable().optional(),
  showEmail: z.boolean().optional(),
  showPhoneNumber: z.boolean().optional(),
});
