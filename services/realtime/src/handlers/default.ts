export const handler = async (event: any) => {
  console.log("[ws-default] hit", {
    requestContext: event?.requestContext,
    body: event?.body,
  });

  return {
    statusCode: 200,
    body: "Ignored.",
  };
};