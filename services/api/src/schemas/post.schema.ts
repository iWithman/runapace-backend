import { z } from "zod";

export const createPostSchema = z.object({
  content: z.string().min(1).max(3000),
  mediaUrls: z.array(z.string().max(800)).optional(),
});
