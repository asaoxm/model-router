"use client";

import { useAuthSnapshot } from "./token-store";

/** True for a friend's account, and for the shared demo account from outside: only the guide is open to them. */
export function useIsMember(): boolean {
  return useAuthSnapshot().user?.role === "member";
}
