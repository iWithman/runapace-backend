import { z } from "zod";

const imageFile = {
  // ✅ allow ANY image mime type (image/jpeg, image/heic, image/avif, image/svg+xml, etc.)
  contentType: z
    .string()
    .min(1)
    .refine((v) => v.startsWith("image/"), "contentType must be an image/* mime type"),

  // ✅ allow any extension; keep it simple + safe
  // - no dot
  // - alphanumeric only
  // - length capped
  fileExt: z
    .string()
    .min(1)
    .max(12)
    .regex(/^[a-zA-Z0-9]+$/, "fileExt must be alphanumeric without '.'"),
};

export const presignSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("avatar"),
    ...imageFile,
  }),

  z.object({
    type: z.literal("club-image"),
    clubId: z.string().min(1),
    ...imageFile,
  }),

  z.object({
    type: z.literal("event-image"),
    clubId: z.string().min(1),
    eventId: z.string().min(1),
    ...imageFile,
  }),

  z.object({
    type: z.literal("post-attachment"),
    clubId: z.string().min(1),
    postId: z.string().min(1),
    ...imageFile,
  }),
]);

export const resolveSchema = z.object({
  keys: z.array(z.string().min(1)).min(1).max(50),
});
