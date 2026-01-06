import { z } from "zod";

export const meetupLocationSchema = z.object({
  placeName: z.string().max(100).optional().nullable(),
  address1: z.string().max(120),
  address2: z.string().max(120).optional().nullable(),
  city: z.string().max(60),
  state: z.string().max(40),
  postalCode: z.string().max(20).optional().nullable(),
  country: z.string().length(2).optional().nullable().default("US")
});

export const scheduleRunSchema = z.object({
  id: z.string().max(60),
  dayOfWeek: z.number().int().min(0).max(6),
  startTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "startTime must be HH:mm"),
  meetupName: z.string().max(120).optional().nullable(),
  meetupNotes: z.string().max(500).optional().nullable(),
  workoutType: z.string().max(200).optional().nullable(),
  distanceMiles: z.number().min(0).max(200).optional().nullable(),
  paceGroup: z.string().max(120).optional().nullable(),
});

export const scheduleSchema = z.object({
  timezone: z.string().min(1).max(60).default("America/New_York"),
  runs: z.array(scheduleRunSchema).max(20).default([]),
});

export const allowedSchema = z
  .object({
    kids: z.boolean().optional().nullable(),
    strollers: z.boolean().optional().nullable(),
    dogs: z.boolean().optional().nullable(),
  })
  .optional()
  .nullable();

export const postRunSocialSchema = z
  .object({
    type: z.string().max(60),
    note: z.string().max(200).optional().nullable(),
  })
  .optional()
  .nullable();

export const experienceLevelSchema = z
  .array(z.string().max(40))
  .max(10)
  .optional()
  .nullable();

export const createClubSchema = z
  .object({
    name: z.string().min(2).max(120),

    homeCity: z.string().min(2).max(120),

    about: z.string().max(2000).optional().nullable(),

    imageKey: z.string().max(400).optional().nullable(),
    imageUrl: z.string().max(800).optional().nullable(),

    allowMemberPosts: z.boolean().optional(),
    visibility: z.enum(["public", "private"]).optional(),

    meetupLocation: meetupLocationSchema,
    schedule: scheduleSchema,

    experienceLevel: experienceLevelSchema,
    noDrop: z.boolean().optional().nullable(),
    postRunSocial: postRunSocialSchema,
    allowed: allowedSchema,

    lat: z.number().min(-90).max(90).optional().nullable(),
    lng: z.number().min(-180).max(180).optional().nullable(),
  })
  .refine((v) => (v.lat === undefined) === (v.lng === undefined), {
    message: "lat and lng must be provided together",
  });

export const patchClubSchema = z
  .object({
    name: z.string().min(2).max(120).optional(),
    homeCity: z.string().min(2).max(120).optional(),
    about: z.string().max(2000).optional().nullable(),

    imageKey: z.string().max(400).optional().nullable(),
    imageUrl: z.string().max(800).optional().nullable(),

    allowMemberPosts: z.boolean().optional(),
    visibility: z.enum(["public", "private"]).optional(),

    meetupLocation: meetupLocationSchema.optional(),
    schedule: scheduleSchema.optional(),

    experienceLevel: experienceLevelSchema,
    noDrop: z.boolean().optional().nullable(),
    postRunSocial: postRunSocialSchema,
    allowed: allowedSchema,

    lat: z.number().min(-90).max(90).optional().nullable(),
    lng: z.number().min(-180).max(180).optional().nullable(),
  })
  .refine((v) => (v.lat === undefined) === (v.lng === undefined), {
    message: "lat and lng must be provided together",
  });

export const changeRoleSchema = z.object({
  role: z.enum(["owner", "admin", "editor", "moderator", "member"]),
});
