"use client";

import { useState } from "react";
import {
  Select,
  Badge,
  Button,
  Card,
  CodeBlock,
  Dialog,
  Icon,
  IconButton,
  Skeleton,
  TextField,
  useSnackbar,
} from "@/components/ui";
import { ErrorState } from "@/components/error-state";
import {
  useAccessKeys,
  useCreateKey,
  useRevokeKey,
  useSettings,
  useUpdateSettings,
} from "@/lib/api/queries";
import type { AccessKey, KeyPrivacy } from "@/lib/api/schemas";

const PRIVACY_OPTIONS: Array<{ value: KeyPrivacy; label: string }> = [
  { value: "any", label: "Any provider" },
  { value: "zdr", label: "Zero-retention providers only" },
  { value: "local", label: "Local models only" },
];

const ROUTE_OPTIONS = [
  { value: "policy", label: "Your routing policy" },
  { value: "router/cheapest", label: "Cheapest" },
  { value: "router/smart", label: "Smart static" },
  { value: "router/cascade", label: "Cheap, then checked" },
];

/** Short text for a key's rules; null when it has none. */
function ruleSummary(key: AccessKey): string | null {
  const parts = [
    key.privacy === "zdr" ? "Zero retention only" : key.privacy === "local" ? "Local only" : null,
    key.defaultRoute ? `Auto: ${ROUTE_OPTIONS.find((option) => option.value === key.defaultRoute)?.label ?? key.defaultRoute}` : null,
    key.monthlyCapUsd ? `Cap $${key.monthlyCapUsd}/month` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}
import { formatDate, formatRelativeTime } from "@/lib/utils/format";

export function AccessKeysSection() {
  const keys = useAccessKeys();
  const create = useCreateKey();
  const revoke = useRevokeKey();
  const settings = useSettings();
  const updateSettings = useUpdateSettings();
  const { show } = useSnackbar();

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [privacy, setPrivacy] = useState<KeyPrivacy>("any");
  const [route, setRoute] = useState("policy");
  const [cap, setCap] = useState("");
  const [capError, setCapError] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toRevoke, setToRevoke] = useState<AccessKey | null>(null);

  const closeCreate = () => {
    setCreateOpen(false);
    setName("");
    setNote("");
    setPrivacy("any");
    setRoute("policy");
    setCap("");
    setCapError(null);
    setSecret(null);
    setError(null);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="type-title-large text-on-surface">Access keys</h2>
          <p className="mt-1 type-body-medium text-on-surface-variant">
            Apps use these to call this gateway. Each key is shown once.
          </p>
        </div>
        <Button icon="add" onClick={() => setCreateOpen(true)}>
          Create key
        </Button>
      </div>

      {settings.data && !settings.data.localAuthEnabled ? (
        <div className="flex flex-wrap items-center gap-2 rounded-card bg-secondary-container px-4 py-3 text-on-secondary-container">
          <Icon name="info" size={20} />
          <p className="min-w-0 flex-1 type-body-medium">
            Auth is off for localhost. Requests work without a key until you turn it on.
          </p>
          <Button
            size="sm"
            variant="tonal"
            onClick={() =>
              updateSettings.mutate(
                { localAuthEnabled: true },
                { onSuccess: () => show({ message: "Local auth enabled" }) },
              )
            }
          >
            Enable
          </Button>
        </div>
      ) : null}

      <Card padded={false}>
        {keys.isError ? (
          <div className="p-4">
            <ErrorState error={keys.error} onRetry={() => void keys.refetch()} />
          </div>
        ) : keys.isLoading ? (
          <div className="space-y-2 p-4">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        ) : (keys.data ?? []).length === 0 ? (
          <p className="p-6 text-center type-body-medium text-on-surface-variant">
            No access keys yet. Create one for each app.
          </p>
        ) : (
          <ul className="divide-y divide-outline-variant/60">
            {(keys.data ?? []).map((key) => (
              <li key={key.id} className="flex flex-wrap items-center gap-2 px-4 py-3">
                <Icon name="key" size={20} className="text-on-surface-variant" />
                <div className="min-w-0">
                  <p className="type-body-medium text-on-surface">{key.name}</p>
                  <p className="type-label-medium text-on-surface-variant">
                    {key.prefix}… · created {formatDate(key.createdAt)}
                    {key.note ? ` · ${key.note}` : ""}
                  </p>
                </div>
                {ruleSummary(key) ? <Badge tone="neutral">{ruleSummary(key)}</Badge> : null}
                <span className="ml-auto text-right type-label-medium text-on-surface-variant">
                  {key.lastUsedAt ? `Used ${formatRelativeTime(key.lastUsedAt)}` : "Never used"}
                </span>
                <IconButton
                  icon="delete"
                  size="sm"
                  label={`Revoke ${key.name}`}
                  onClick={() => setToRevoke(key)}
                />
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Dialog
        open={createOpen}
        onOpenChange={(open) => (open ? setCreateOpen(true) : closeCreate())}
        title={secret ? "Copy this key now" : "Create an access key"}
        description={
          secret
            ? "This is the only time the full key is shown. Store it somewhere safe."
            : "Name the app so you can tell keys apart later."
        }
        footer={
          secret ? (
            <Button
              onClick={() =>
                navigator.clipboard
                  .writeText(secret)
                  .then(() => show({ message: "Key copied" }))
                  .catch(() => show({ message: "Copy failed. Select the key instead." }))
              }
            >
              Copy key
            </Button>
          ) : (
            <>
              <Button variant="text" onClick={closeCreate}>
                Cancel
              </Button>
              <Button
                loading={create.isPending}
                onClick={() => {
                  if (!name.trim()) {
                    setError("Give the key a name.");
                    return;
                  }
                  const capUsd = cap.trim() ? Number(cap) : null;
                  if (capUsd !== null && !(Number.isFinite(capUsd) && capUsd > 0)) {
                    setCapError("Enter the monthly cap in dollars, for example 5, or leave it empty.");
                    return;
                  }
                  create.mutate(
                    {
                      name: name.trim(),
                      note: note.trim() || undefined,
                      privacy,
                      defaultRoute: route === "policy" ? null : route,
                      monthlyCapUsd: capUsd,
                    },
                    {
                      onSuccess: (result) => {
                        setSecret(result.secret);
                        void keys.refetch();
                      },
                      onError: (mutationError) => setError(mutationError.message),
                    },
                  );
                }}
              >
                Create key
              </Button>
            </>
          )
        }
      >
        {secret ? (
          <div className="space-y-2">
            <CodeBlock code={secret} language="key" />
            <p className="type-label-medium text-on-surface-variant">
              Revoking a key immediately stops apps using it.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <TextField
              label="Name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Production server"
              error={error ?? undefined}
            />
            <TextField
              label="Note (optional)"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Used by the API worker"
            />
            <div>
              <p className="mb-1.5 type-label-large text-on-surface-variant">Data rule</p>
              <Select
                id="key-privacy"
                label="Data rule"
                value={privacy}
                onValueChange={(value) => setPrivacy(value as KeyPrivacy)}
                options={PRIVACY_OPTIONS}
                className="w-full"
              />
            </div>
            <div>
              <p className="mb-1.5 type-label-large text-on-surface-variant">When an app asks for auto</p>
              <Select
                id="key-route"
                label="When an app asks for auto"
                value={route}
                onValueChange={setRoute}
                options={ROUTE_OPTIONS}
                className="w-full"
              />
            </div>
            <TextField
              label="Monthly spending cap in USD (optional)"
              value={cap}
              inputMode="decimal"
              onChange={(event) => {
                setCap(event.target.value);
                setCapError(null);
              }}
              placeholder="No cap"
              error={capError ?? undefined}
            />
            <p className="type-label-medium text-on-surface-variant">
              The data rule is a hard limit: requests from this key never reach other providers. At the cap, requests stop until the next month.
            </p>
          </div>
        )}
      </Dialog>

      <Dialog
        open={Boolean(toRevoke)}
        onOpenChange={(open) => !open && setToRevoke(null)}
        title="Revoke this key?"
        description={`Any app using “${toRevoke?.name ?? ""}” will stop working immediately. This cannot be undone.`}
        footer={
          <>
            <Button variant="text" onClick={() => setToRevoke(null)}>
              Keep key
            </Button>
            <Button
              variant="danger"
              loading={revoke.isPending}
              onClick={() => {
                if (!toRevoke) return;
                const previous = toRevoke;
                revoke.mutate(previous.id, {
                  onSuccess: () => {
                    setToRevoke(null);
                    show({
                      message: `${previous.name} revoked`,
                      actionLabel: "Undo",
                      onAction: () =>
                        create.mutate(
                          { name: previous.name, note: previous.note ?? undefined },
                          { onSuccess: () => void keys.refetch() },
                        ),
                    });
                  },
                  onError: (mutationError) => show({ message: mutationError.message }),
                });
              }}
            >
              Revoke key
            </Button>
          </>
        }
      >
        <p className="type-body-medium text-on-surface-variant">
          Keys are not recoverable. Create a new one if you change your mind.
        </p>
      </Dialog>
    </div>
  );
}
