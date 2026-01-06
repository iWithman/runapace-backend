import { ZodSchema } from "zod";
import { badRequest } from "./http";

export const validateBody = async (event: any, schema: ZodSchema) => {
  let body: any = {};
  try {
    body = event?.body ? JSON.parse(event.body) : {};
  } catch {
    return badRequest("Invalid JSON body", event);
  }

  const res = schema.safeParse(body);
  if (!res.success) {
    const msg = res.error.issues?.[0]?.message || "Validation error";
    return badRequest(msg, event);
  }
  return res.data;
};
