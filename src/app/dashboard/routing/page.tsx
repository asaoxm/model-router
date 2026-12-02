import type { Metadata } from "next";
import { RoutingView } from "@/features/routing/routing-view";

export const metadata: Metadata = { title: "Routing" };

export default function RoutingPage() {
  return <RoutingView />;
}
