"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Button,
  Card,
  CodeBlock,
  EmptyState,
  Icon,
  IconButton,
  Skeleton,
  StatCard,
  StatusDot,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  useSnackbar,
} from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import { HomeTabs } from "@/components/shell/home-tabs";
import { Guide } from "@/features/guide/guide";
import { EMPTY_REQUEST_FILTERS, useRequests, useStats, useStatus } from "@/lib/api/queries";
import { useIsMember } from "@/lib/auth/role";
import { useAuthSnapshot } from "@/lib/auth/token-store";
import { useGreeting } from "@/lib/hooks/use-greeting";
import { formatCost, formatLatency, formatNumber, formatRelativeTime } from "@/lib/utils/format";
import type { GatewayStatus } from "@/lib/api/schemas";

const STATUS_LABEL: Record<GatewayStatus["health"], { label: string; tone: "success" | "warning" | "error" }> = {
  running: { label: "Gateway running", tone: "success" },
  degraded: { label: "Degraded", tone: "warning" },
  setup_needed: { label: "Setup needed", tone: "error" },
};

function snippets(baseUrl: string) {
  return {
    curl: `curl ${baseUrl}/chat/completions \\
  -H "Authorization: Bearer $MODELROUTER_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "router/balanced",
    "messages": [{ "role": "user", "content": "Say hello" }]
  }'`,
    typescript: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${baseUrl}",
  apiKey: process.env.MODELROUTER_KEY,
});

const reply = await client.chat.completions.create({
  model: "router/balanced",
  messages: [{ role: "user", content: "Say hello" }],
});`,
    python: `from openai import OpenAI

client = OpenAI(
    base_url="${baseUrl}",
    api_key=os.environ["MODELROUTER_KEY"],
)

reply = client.chat.completions.create(
    model="router/balanced",
    messages=[{"role": "user", "content": "Say hello"}],
)`,
  };
}

/** The owner sees the whole gateway; a friend sees the guide. */
export function HomeView() {
  const hello = useGreeting();
  const member = useIsMember();
  const { ready } = useAuthSnapshot();
  // Who is here is known after one request. Showing the owner's page first would flash it at a friend.
  if (!ready) return <Skeleton className="h-64" />;
  return member ? (
    <div className="space-y-6">
      <h2 className="type-headline-small text-on-surface">{hello}</h2>
      <Guide />
    </div>
  ) : <OwnerHome />;
}

function OwnerHome() {
  const status = useStatus();
  const stats = useStats("24h");
  const requests = useRequests(EMPTY_REQUEST_FILTERS);
  const { show } = useSnackbar();
  const router = useRouter();
  const hello = useGreeting();
  const data = status.data;
  const health = data ? STATUS_LABEL[data.health] : null;
  const recent = requests.data?.pages.flatMap((page) => page.items).slice(0, 5) ?? [];
  const total = requests.data?.pages[0]?.total ?? 0;
  // The gateway does not know the address people reach it by; this page does.
  const baseUrl = data ? data.baseUrl || `${window.location.origin}/api/v1` : "http://localhost:8787/api/v1";
  const code = snippets(baseUrl);

  const copy = async (value: string, message: string) => {
    try {
      await navigator.clipboard.writeText(value);
      show({ message });
    } catch {
      show({ message: "Copy failed. Select the text instead." });
    }
  };

  return (
    <div className="space-y-6">
      <HomeTabs />
      <section className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="type-headline-small text-on-surface">{hello}</h2>
          {health && data ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-2 type-body-medium text-on-surface-variant">
              <StatusDot tone={health.tone} label={health.label} />
              <span aria-hidden="true">·</span>
              <span>{data.runtime === "local" ? "Local" : "Workers"}</span>
              <span aria-hidden="true">·</span>
              <span>{formatNumber(data.catalogSize)} models in the catalog</span>
            </div>
          ) : (
            <Skeleton className="mt-2 h-4 w-64" />
          )}
        </div>
        {data?.health === "setup_needed" ? (
          <Button variant="tonal" icon="rocket_launch" onClick={() => router.push("/dashboard/welcome")}>
            Finish setup
          </Button>
        ) : null}
      </section>

      {status.isError ? <ErrorState error={status.error} onRetry={() => void status.refetch()} /> : null}

      <Guide />

      <section aria-label="Last 24 hours" className="grid gap-3 sm:grid-cols-3">
        {stats.data ? (
          <>
            <StatCard
              label="Requests"
              value={formatNumber(stats.data.requests)}
              detail="Last 24 hours"
              series={stats.data.requestSeries.map((point) => point.v)}
              href="/dashboard/activity?range=24h"
            />
            <StatCard
              label="Spend"
              value={formatCost(stats.data.spendUsd)}
              detail="Last 24 hours"
              series={stats.data.spendSeries.map((point) => point.v)}
              href="/dashboard/activity?range=24h"
            />
            <StatCard
              label="Speed"
              value={formatLatency(stats.data.avgLatencyMs)}
              detail="Average latency"
              series={stats.data.latencySeries.map((point) => point.v)}
              href="/dashboard/activity?range=24h"
            />
          </>
        ) : (
          <>
            <Skeleton className="h-[104px]" />
            <Skeleton className="h-[104px]" />
            <Skeleton className="h-[104px]" />
          </>
        )}
      </section>

      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="type-title-medium text-on-surface">Connect your app</h2>
            <p className="mt-0.5 type-body-medium text-on-surface-variant">
              Point any OpenAI SDK at the gateway and pick a routing style.
            </p>
          </div>
          <Button variant="tonal" size="sm" icon="content_copy" onClick={() => void copy(baseUrl, "Base URL copied")}>
            Copy
          </Button>
        </div>

        <div className="mt-4 flex items-center gap-2 rounded-field border border-outline-variant bg-surface-container-lowest px-3 py-2">
          <Icon name="link" size={18} className="text-on-surface-variant" />
          <code className="min-w-0 flex-1 truncate font-mono text-[13px] text-on-surface">{baseUrl}</code>
          <IconButton icon="content_copy" label="Copy base URL" size="sm" onClick={() => void copy(baseUrl, "Base URL copied")} />
        </div>

        <Tabs defaultValue="curl" className="mt-4">
          <TabsList aria-label="Code snippets">
            <TabsTrigger value="curl">curl</TabsTrigger>
            <TabsTrigger value="typescript">TypeScript</TabsTrigger>
            <TabsTrigger value="python">Python</TabsTrigger>
          </TabsList>
          <TabsContent value="curl">
            <CodeBlock code={code.curl} language="bash" />
          </TabsContent>
          <TabsContent value="typescript">
            <CodeBlock code={code.typescript} language="ts" />
          </TabsContent>
          <TabsContent value="python">
            <CodeBlock code={code.python} language="python" />
          </TabsContent>
        </Tabs>
      </Card>

      <Card padded={false}>
        <div className="flex items-center justify-between px-5 pb-2 pt-5">
          <h2 className="type-title-medium text-on-surface">Recent activity</h2>
          <Link href="/dashboard/activity" className="inline-flex items-center gap-1 rounded-pill px-2 py-1 type-label-large text-primary hover:bg-primary/8">
            View all
            <Icon name="arrow_forward" size={16} />
          </Link>
        </div>

        {requests.isError ? (
          <div className="px-5 pb-5">
            <ErrorState error={requests.error} onRetry={() => void requests.refetch()} />
          </div>
        ) : requests.isLoading ? (
          <div className="space-y-2 px-5 pb-5">
            {[0, 1, 2].map((row) => (
              <Skeleton key={row} className="h-11" />
            ))}
          </div>
        ) : recent.length === 0 ? (
          <EmptyState
            icon="bolt"
            title="No requests yet"
            description="Send your first message from the playground to see activity here."
            action={
              <Link href="/dashboard/playground">
                <Button variant="tonal" icon="chat_bubble">Open Playground</Button>
              </Link>
            }
          />
        ) : (
          <ul className="divide-y divide-outline-variant/60">
            {recent.map((row) => (
              <li key={row.id}>
                <Link
                  href={`/dashboard/activity/${row.id}`}
                  className="flex items-center gap-3 px-5 py-3 hover:bg-surface-container-high/60"
                >
                  <Icon
                    name={row.status === "ok" ? "check_circle" : "error"}
                    size={18}
                    className={row.status === "ok" ? "text-success" : "text-error"}
                  />
                  <span className="min-w-0 flex-1 truncate type-body-medium text-on-surface">
                    {row.requestedModel} <span className="text-on-surface-variant">→</span> {row.servedModel}
                    {row.retried ? (
                      <span className="ml-2 inline-flex items-center gap-1 type-label-medium text-warning">
                        <Icon name="replay" size={14} /> retried
                      </span>
                    ) : null}
                  </span>
                  <span className="hidden text-right type-label-medium text-on-surface-variant sm:block">
                    {row.providerName}
                  </span>
                  <span className="w-16 text-right type-label-medium text-on-surface-variant">
                    {formatLatency(row.latencyMs)}
                  </span>
                  <span className="hidden w-20 text-right type-label-medium text-on-surface-variant sm:block">
                    {formatCost(row.costUsd)}
                  </span>
                  <span className="w-16 text-right type-label-medium text-on-surface-variant">
                    {formatRelativeTime(row.at)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {total > 0 ? (
        <p className="type-label-medium text-on-surface-variant">
          Showing the latest {recent.length} of {formatNumber(total)} requests from the last 24 hours.
        </p>
      ) : null}
    </div>
  );
}
