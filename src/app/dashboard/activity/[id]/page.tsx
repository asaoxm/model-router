import type { Metadata } from "next";
import { RequestDetail } from "@/features/activity/request-detail";

export const metadata: Metadata = { title: "Request" };

/** Activity links encode the id; a malformed address falls through to the detail's own error state. */
function decodeId(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export default async function RequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RequestDetail id={decodeId(id)} />;
}
