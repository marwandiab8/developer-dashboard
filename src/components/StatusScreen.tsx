"use client";

import type { ReactNode } from "react";

/** A full-page message shown before the dashboard opens (signing in, loading, or a problem). */
export function StatusScreen({
  title,
  message,
  action,
  children,
}: {
  title: string;
  message?: string;
  action?: { label: string; onClick: () => void; disabled?: boolean };
  children?: ReactNode;
}) {
  return (
    <div className="dd-surface">
      <div className="flex min-h-screen items-center justify-center px-4 py-10">
        <section className="dd-panel w-full max-w-md space-y-4 text-center" role="status" aria-live="polite">
          <p className="dd-subtitle">Developer Dashboard</p>
          <h1 className="dd-section-title text-2xl">{title}</h1>
          {message ? <p className="text-sm leading-6 text-slate-600">{message}</p> : null}
          {action ? (
            <button
              type="button"
              className="dd-btn dd-btn--primary w-full justify-center"
              onClick={action.onClick}
              disabled={action.disabled}
            >
              {action.label}
            </button>
          ) : null}
          {children}
        </section>
      </div>
    </div>
  );
}
