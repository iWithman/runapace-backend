import { z } from "zod";

export const presignSchema = z.object({
  folder: z.enum(["clubs", "posts", "avatars"]),
  contentType: z.string().min(3).max(100),
  fileExt: z.string().min(1).max(10)
});
