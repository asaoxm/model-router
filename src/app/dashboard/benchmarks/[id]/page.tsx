import type { Metadata } from "next";
import { BenchmarkRunView } from "@/features/benchmarks/benchmark-run-view";

export const metadata: Metadata = { title: "Benchmark" };

export default async function BenchmarkRunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <BenchmarkRunView id={id} />;
}
