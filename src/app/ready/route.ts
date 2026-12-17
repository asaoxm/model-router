import { getApp, getRuntime } from "@server/runtime";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  await getRuntime().ready;
  const url = new URL(request.url);
  url.pathname = "/ready";
  return getApp().fetch(new Request(url, { method: "GET" }));
}
