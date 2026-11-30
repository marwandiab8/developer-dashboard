"use client";

import { Fragment, type ReactNode } from "react";
import { useAuth } from "../lib/auth/useAuth";
import { StatusScreen } from "./StatusScreen";

/**
 * The dashboard is one site with one set of data in Firebase, so there is nothing to show
 * until you sign in. Everything inside is rebuilt from scratch for each signed-in account.
 */
export function SignInGate({ children }: { children: ReactNode }) {
  const auth = useAuth();

  if (auth.status === "authenticated" && auth.user) {
    return <Fragment key={auth.user.uid}>{children}</Fragment>;
  }

  if (auth.status === "loading") {
    return <StatusScreen title="Checking sign-in…" />;
  }

  return (
    <StatusScreen
      title="Sign in to open your dashboard"
      message="Your projects, ideas and tasks are saved in Firebase, so you see the same dashboard on every device."
      action={{ label: "Sign in with Google", onClick: () => void auth.signInWithGoogle() }}
    >
      {auth.lastError ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
          {auth.lastError}
        </p>
      ) : null}
    </StatusScreen>
  );
}
