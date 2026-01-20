const requestIdFrom = (event: any) =>
  event?.requestContext?.requestId ||
  event?.requestContext?.requestId ||
  event?.headers?.["x-request-id"] ||
  "unknown";

export const json = (statusCode: number, data: any, event?: any) => {
  const requestId = event ? requestIdFrom(event) : undefined;
  return {
    statusCode,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requestId, data }),
  };
};

export const errorJson = (statusCode: number, code: string, message: string, event?: any) => {
  const requestId = event ? requestIdFrom(event) : undefined;
  return {
    statusCode,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requestId, error: { code, message } }),
  };
};

export const planLimit = (
  message: string,
  details: {
    feature: string;
    limit?: number;
    used?: number;
    period?: "month" | "total";
    resetsAt?: string;
    plan?: string;
  },
  event?: any
) => {
  const requestId = event ? requestIdFrom(event) : undefined;

  return {
    statusCode: 403,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      requestId,
      error: {
        code: "PLAN_LIMIT",
        message,
        details,
      },
    }),
  };
};


export const badRequest = (message = "Bad Request", event?: any) =>
  errorJson(400, "BAD_REQUEST", message, event);

export const unauthorized = (message = "Unauthorized", event?: any) =>
  errorJson(401, "UNAUTHORIZED", message, event);

export const forbidden = (message = "Forbidden", event?: any) =>
  errorJson(403, "FORBIDDEN", message, event);

export const notFound = (message = "Not Found", event?: any) =>
  errorJson(404, "NOT_FOUND", message, event);

export const conflict = (message = "Conflict", event?: any) =>
  errorJson(409, "CONFLICT", message, event);
