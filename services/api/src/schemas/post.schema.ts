import { z } from "zod";

export const createPostSchema = z.object({
  content: z.string().min(1).max(3000),
  mediaKeys: z.array(z.string()).optional()
});
