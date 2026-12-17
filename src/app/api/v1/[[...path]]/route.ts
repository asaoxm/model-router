import { getApp, getRuntime } from "@server/runtime";

export const dynamic = "force-dynamic";

async function handle(request: Request): Promise<Response> {
  await getRuntime().ready;
  return getApp().fetch(request);
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
