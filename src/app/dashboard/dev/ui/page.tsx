"use client";

import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  Chip,
  CodeBlock,
  DataList,
  Dialog,
  EmptyState,
  Icon,
  IconButton,
  LinearProgress,
  List,
  ListItem,
  Menu,
  SearchBar,
  SegmentedButton,
  Select,
  SideSheet,
  Skeleton,
  StatCard,
  StatusDot,
  Stepper,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  TextField,
  Tooltip,
  useSnackbar,
  type Column,
} from "@/components/ui";
import { AppearanceSection } from "@/features/settings/appearance-section";
import { USE_MOCKS } from "@/lib/api/client";
import { useSetMockRuntime, useStatus } from "@/lib/api/queries";
import { formatCost } from "@/lib/utils/format";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card>
      <h2 className="type-title-medium text-on-surface">{title}</h2>
      <div className="mt-3 flex flex-wrap items-center gap-2">{children}</div>
    </Card>
  );
}

const SAMPLE_ROWS = [
  { id: "a", name: "llama-3.3-70b-instruct", providers: 4, price: 0.12 },
  { id: "b", name: "gpt-4o", providers: 3, price: 2.5 },
  { id: "c", name: "mistral-small", providers: 2, price: 0.2 },
];

export default function UiKitPage() {
  const { show } = useSnackbar();
  const status = useStatus();
  const setRuntime = useSetMockRuntime();
  const [selected, setSelected] = useState("filter");
  const [segment, setSegment] = useState("a");
  const [dialog, setDialog] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [text, setText] = useState("");
  const [select, setSelect] = useState("one");
  const [checked, setChecked] = useState(true);

  const columns: Column<(typeof SAMPLE_ROWS)[number]>[] = [
    { key: "name", header: "Model", cell: (row) => <span className="type-body-medium">{row.name}</span> },
    { key: "providers", header: "Providers", width: "w-24", align: "end", cell: (row) => row.providers },
    { key: "price", header: "Price", width: "w-24", align: "end", cell: (row) => formatCost(row.price) },
  ];

  return (
    <div className="space-y-4">
      <div>
        <h2 className="type-title-large text-on-surface">UI kit</h2>
        <p className="mt-1 type-body-medium text-on-surface-variant">
          Every component, in both modes. Toggle Appearance below to check dark.
        </p>
      </div>

      <Section title="Buttons">
        <Button>Filled</Button>
        <Button variant="tonal">Tonal</Button>
        <Button variant="outlined">Outlined</Button>
        <Button variant="text">Text</Button>
        <Button variant="danger">Danger</Button>
        <Button loading>Loading</Button>
        <Button icon="add">With icon</Button>
        <Button disabled>Disabled</Button>
      </Section>

      <Section title="Chips and badges">
        <Chip selected={selected === "filter"} onClick={() => setSelected("filter")}>Filter</Chip>
        <Chip selected={selected === "other"} onClick={() => setSelected("other")}>Another</Chip>
        <Chip variant="assist" icon="check_circle">Assist</Chip>
        <Chip icon="filter_alt" onRemove={() => show({ message: "Chip removed" })}>Removable</Chip>
        <Badge tone="success">Ready</Badge>
        <Badge tone="warning">Degraded</Badge>
        <Badge tone="error">Failed</Badge>
        <Badge tone="primary">Custom</Badge>
        <StatusDot tone="success" label="Gateway running" />
        <StatusDot tone="neutral" label="No key" />
      </Section>

      <Section title="Inputs">
        <TextField label="Search" leadingIcon="search" placeholder="Type here" className="max-w-xs" helper="Helper text" />
        <TextField label="With error" defaultValue="bad value" error="That value is not valid." className="max-w-xs" />
        <Select
          label="Select"
          value={select}
          onValueChange={setSelect}
          options={[
            { value: "one", label: "Balanced" },
            { value: "two", label: "Cheapest" },
            { value: "three", label: "Fastest" },
          ]}
        />
        <SegmentedButton
          label="Segmented"
          value={segment}
          onChange={setSegment}
          options={[
            { value: "a", label: "Simple" },
            { value: "b", label: "Advanced" },
          ]}
        />
        <SearchBar value={text} onChange={(event) => setText(event.target.value)} placeholder="Search" aria-label="Search" className="max-w-sm" />
      </Section>

      <Section title="Controls">
        <Switch checked={checked} onCheckedChange={setChecked} label="Keep a request log" description="Metadata only." className="w-full" />
        <Tooltip label="A tooltip">
          <IconButton icon="help" label="Help" />
        </Tooltip>
        <Menu
          trigger={<Button variant="outlined">Open menu</Button>}
          items={[
            { label: "First action", icon: "bolt" },
            { label: "Second action", icon: "tune", separatorBefore: true },
            { label: "Destructive", icon: "delete", danger: true },
          ]}
        />
        <Stepper steps={["One", "Two", "Three"]} current={1} />
      </Section>

      <Section title="Overlays">
        <Button variant="outlined" onClick={() => setDialog(true)}>Open dialog</Button>
        <Button variant="outlined" onClick={() => setSheet(true)}>Open sheet</Button>
        <Button variant="tonal" onClick={() => show({ message: "Saved", actionLabel: "Undo", onAction: () => show({ message: "Undone" }) })}>
          Show snackbar
        </Button>
      </Section>

      <Section title="Progress and skeletons">
        <div className="w-full"><LinearProgress label="Loading" /></div>
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-8 w-24" />
      </Section>

      <Section title="Data">
        <div className="grid w-full gap-3 sm:grid-cols-3">
          <StatCard label="Requests" value="1,284" detail="Last 24 hours" series={[3, 8, 5, 12, 9, 14]} href="/dashboard/activity" />
          <div className="rounded-card bg-surface-container-low p-4">
            <p className="type-label-large text-on-surface-variant">Status dot</p>
            <StatusDot tone="warning" label="Degraded" className="mt-2" />
          </div>
        </div>
        <div className="w-full">
          <List label="List">
            <ListItem title="Ollama" description="4 models" trailing={<Badge tone="success">Local</Badge>} />
            <ListItem title="OpenAI" description="Key set" trailing={<Badge tone="neutral">Cloud</Badge>} />
          </List>
        </div>
        <div className="w-full">
          <CodeBlock code={"curl http://localhost:8787/api/v1/chat/completions \\\n  -d '{\"model\":\"router/balanced\"}'"} language="bash" />
        </div>
        <div className="w-full overflow-hidden rounded-card border border-outline-variant">
          <DataList label="Sample" rows={SAMPLE_ROWS} columns={columns} getRowKey={(row) => row.id} className="h-40" />
        </div>
        <div className="w-full">
          <EmptyState icon="inbox" title="Nothing here yet" description="Empty states teach the next step." action={<Button size="sm">Do the thing</Button>} />
        </div>
      </Section>

      <Card>
        <h2 className="type-title-medium text-on-surface">Tabs</h2>
        <Tabs defaultValue="curl" className="mt-3">
          <TabsList aria-label="Snippets">
            <TabsTrigger value="curl">curl</TabsTrigger>
            <TabsTrigger value="ts">TypeScript</TabsTrigger>
          </TabsList>
          <TabsContent value="curl">curl example</TabsContent>
          <TabsContent value="ts">TypeScript example</TabsContent>
        </Tabs>
      </Card>

      <div>
        <h2 className="type-title-large text-on-surface">Appearance</h2>
        <div className="mt-3">
          <AppearanceSection />
        </div>
      </div>

      <Card>
        <h2 className="type-title-medium text-on-surface">Mock gateway</h2>
        <p className="mt-0.5 type-body-medium text-on-surface-variant">
          Mocks {USE_MOCKS ? "are on" : "are off"}. Runtime: {status.data?.runtime ?? "…"}.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="outlined"
            size="sm"
            onClick={() =>
              setRuntime.mutate(status.data?.runtime === "worker" ? "local" : "worker", {
                onSuccess: () => show({ message: "Runtime switched. Reloading." }),
                onSettled: () => window.setTimeout(() => window.location.reload(), 400),
              })
            }
          >
            Switch to {status.data?.runtime === "worker" ? "Local" : "Worker"}
          </Button>
          <Button
            variant="text"
            size="sm"
            icon="restart_alt"
            onClick={() =>
              fetch("/admin/api/dev/reset", { method: "POST" }).finally(() => window.location.reload())
            }
          >
            Reset mock data
          </Button>
        </div>
        <p className="mt-2 flex items-center gap-1 type-label-medium text-on-surface-variant">
          <Icon name="info" size={14} />
          Worker mode requires a sign-in; use any token of 4+ characters in the mock.
        </p>
      </Card>

      <Dialog
        open={dialog}
        onOpenChange={setDialog}
        title="Delete logs?"
        description="Every stored request is removed. This cannot be undone."
        footer={
          <>
            <Button variant="text" onClick={() => setDialog(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => setDialog(false)}>Delete logs</Button>
          </>
        }
      >
        <p className="type-body-medium text-on-surface-variant">Settings and keys are kept.</p>
      </Dialog>

      <SideSheet open={sheet} onOpenChange={setSheet} title="Detail sheet" description="Bottom sheet on compact, side sheet above 600 px.">
        <p className="type-body-medium text-on-surface-variant">
          Sheets are for detail. Dialogs are for decisions.
        </p>
      </SideSheet>
    </div>
  );
}
