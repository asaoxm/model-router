"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { BrandMark } from "@/components/brand-mark";
import { Button, Card, Icon, TextField } from "@/components/ui";
import { ADMIN_BASE } from "@/lib/api/client";
import { useLogin } from "@/lib/api/queries";
import { demoCredentialsSchema, type DemoCredentials } from "@/lib/auth/schemas";
import { safeNextPath } from "@/lib/auth/session";

export default function ControlPage() {
  const router = useRouter();
  const login = useLogin();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [demo, setDemo] = useState<DemoCredentials | null>(null);

  const signIn = (credentials: { email: string; password: string }) => {
    setError(null);
    login.mutate(credentials, {
      onSuccess: () => router.replace(safeNextPath(window.location.search)),
      onError: (mutationError) => setError(mutationError.message),
    });
  };

  // Demo credentials are runtime data, never compiled in: the endpoint 404s
  // unless demo mode is fully configured on the server.
  useEffect(() => {
    let cancelled = false;
    void fetch(`${ADMIN_BASE}/auth/demo-credentials`, { credentials: "same-origin" })
      .then(async (response) => (response.ok ? demoCredentialsSchema.parse(await response.json()) : null))
      .then((value) => {
        if (!cancelled) setDemo(value);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="flex min-h-dvh items-center justify-center bg-surface px-4 py-10">
      <div className="w-full max-w-[400px]">
        <div className="mb-6 flex items-center gap-3">
          <BrandMark className="h-11 w-11 rounded-2xl" />
          <div>
            <p className="type-title-large text-on-surface">ModelRouter</p>
            <p className="type-label-medium text-on-surface-variant">Admin console</p>
          </div>
        </div>

        <Card>
          <h1 className="type-title-large text-on-surface">Sign in</h1>
          <p className="mt-1 type-body-medium text-on-surface-variant">
            Use the account created with <code className="rounded bg-surface-container-high px-1 font-mono">npm run auth:create-user</code>.
          </p>

          <form
            className="mt-4 space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              signIn({ email, password });
            }}
          >
            <TextField
              label="Email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
            />
            <TextField
              label="Password"
              type="password"
              autoComplete="current-password"
              value={password}
              error={error ?? undefined}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Your password"
            />
            <Button
              type="submit"
              className="w-full"
              loading={login.isPending}
              disabled={email.trim().length === 0 || password.length === 0}
            >
              Sign in
            </Button>
          </form>

          {demo ? (
            <button
              type="button"
              className="mt-3 w-full rounded-pill px-3 py-2 type-label-large text-primary hover:bg-primary/8"
              onClick={() => {
                setEmail(demo.credentials.email);
                setPassword(demo.credentials.password);
                signIn(demo.credentials);
              }}
              disabled={login.isPending}
            >
              Sign in with the demo account
            </button>
          ) : null}

          <p className="mt-4 flex items-start gap-2 type-label-medium text-on-surface-variant">
            <Icon name="lock" size={16} className="mt-0.5" />
            The session stays in memory and renews from a secure cookie. Signing out revokes every device.
          </p>
        </Card>
      </div>
    </div>
  );
}
