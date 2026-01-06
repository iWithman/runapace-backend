import { z } from "zod";

export const createEventSchema = z.object({
  title: z.string().min(2).max(120),
  startAt: z.string().min(10).max(40), // ISO string
  location: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
});

export const patchEventSchema = createEventSchema.partial();
