"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Menu, type MenuItem } from "@/components/ui";
import { useLogout } from "@/lib/api/queries";
import { loginHref } from "@/lib/auth/session";
import { useAuthSnapshot } from "@/lib/auth/token-store";

/**
 * The one account affordance: a button in the existing right cluster of the
 * top bar, with a menu whose only action is signing out. Copy follows the UI
 * vocabulary ("Sign in" / "Sign out").
 */
export function AccountMenu() {
  const router = useRouter();
  const pathname = usePathname() ?? "/";
  const auth = useAuthSnapshot();
  const logout = useLogout();

  if (!auth.user) {
    return (
      <Link
        href={loginHref(pathname)}
        aria-label="Sign in"
        title="Sign in"
        className="state-layer flex h-11 w-11 items-center justify-center rounded-pill text-on-surface-variant hover:bg-on-surface/8"
      >
        <span className="material-symbols-rounded" aria-hidden="true">
          account_circle
        </span>
      </Link>
    );
  }

  const email = auth.user.email;
  const initials = (email.split("@")[0] ?? email).slice(0, 2).toUpperCase();
  const items: MenuItem[] = [
    { label: email, icon: "person", disabled: true },
    {
      label: "Sign out",
      icon: "logout",
      danger: true,
      separatorBefore: true,
      onSelect: () =>
        logout.mutate(undefined, {
          onSuccess: () => router.replace("/control"),
        }),
    },
  ];

  return (
    <Menu
      align="end"
      items={items}
      trigger={
        <button
          type="button"
          aria-label={`Account: ${email}`}
          title={email}
          className="state-layer flex h-11 w-11 items-center justify-center rounded-pill bg-secondary-container type-label-large text-on-secondary-container hover:bg-on-surface/8"
        >
          {initials}
        </button>
      }
    />
  );
}
