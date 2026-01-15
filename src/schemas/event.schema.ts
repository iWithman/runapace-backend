import { z } from "zod";
import { meetupLocationSchema } from "./club.schema";

export const createEventSchema = z.object({
  title: z.string().min(2).max(120),
  startAt: z.string().min(10).max(40), // ISO string
  location: meetupLocationSchema,
  description: z.string().max(2000).optional(),
  status: z.enum(["scheduled", "canceled"]).optional()
});

export const patchEventSchema = createEventSchema.partial();
