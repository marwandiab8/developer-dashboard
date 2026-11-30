import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import type { User } from "firebase/auth";
import { AppShell } from "../src/components/AppShell";
import { seedDashboardData } from "../src/lib/seed";

type AuthFixtureState = {
  status: "loading" | "authenticated" | "unauthenticated";
  user: User | null;
  lastError: string | null;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
};

const authFixture = vi.hoisted<AuthFixtureState>(() => ({
  status: "loading",
  user: null,
  lastError: null,
  signInWithGoogle: vi.fn(),
  signOut: vi.fn(),
}));

const dashboardFixture = {
  data: seedDashboardData(),
  isMutationReady: true,
  syncStatus: "synced" as "synced" | "saving" | "offline" | "error" | "loading",
  connectionProblem: null as string | null,
  lastActionError: null as string | null,
  clearLastActionError: vi.fn(),
  runQuickCapture: vi.fn(),
};

const signedInUser = {
  uid: "u1",
  email: "dev@example.com",
  displayName: "Developer",
  photoURL: "https://example.com/photo.jpg",
} as User;

vi.mock("../src/lib/auth/useAuth", () => ({
  useAuth: () => authFixture,
}));

vi.mock("../src/lib/repositories/repositoryContext", () => ({
  useDashboard: () => dashboardFixture,
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

const mountShell = () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      createElement(
        AppShell,
        null,
        createElement("div", { "data-testid": "shell-child" }, "Dashboard content"),
      ),
    );
  });

  return { container, root };
};

describe("AppShell (signed in, Firebase only)", () => {
  beforeEach(() => {
    // The shell is only ever shown to a signed-in user (SignInGate handles everyone else).
    authFixture.status = "authenticated";
    authFixture.user = signedInUser;
    authFixture.lastError = null;
    authFixture.signInWithGoogle = vi.fn();
    authFixture.signOut = vi.fn();
    dashboardFixture.runQuickCapture.mockReset();
    dashboardFixture.runQuickCapture.mockResolvedValue({ ok: true });
    dashboardFixture.isMutationReady = true;
    dashboardFixture.syncStatus = "synced";
    dashboardFixture.connectionProblem = null;
    dashboardFixture.lastActionError = null;
  });

  it("uses one compact navigation model without a sidebar, hamburger, or floating add button", () => {
    const { container, root } = mountShell();

    try {
      expect(container.querySelector("aside")).toBeNull();
      expect(container.querySelector('button[aria-label="Open primary navigation"]')).toBeNull();
      expect(container.querySelector(".fixed.rounded-full.bg-emerald-600")).toBeNull();

      const mobileNavigation = container.querySelector('nav[aria-label="Mobile navigation"]');
      expect(mobileNavigation).not.toBeNull();
      expect(Array.from(mobileNavigation?.children[0]?.children ?? []).map((item) => item.textContent?.trim()))
        .toEqual(["Home", "Projects", "Ideas", "+Add"]);

      const desktopNavigation = container.querySelector('nav[aria-label="Primary navigation"]');
      expect(Array.from(desktopNavigation?.children ?? []).map((item) => item.textContent))
        .toEqual(["Home", "Projects", "Ideas"]);
    } finally {
      root.unmount();
      document.body.innerHTML = "";
    }
  });

  it("says everything is saved in Firebase and never mentions a local copy or sync", () => {
    const { container, root } = mountShell();

    try {
      expect(container.textContent).toContain("Dashboard content");
      expect(container.textContent).toContain("All changes saved in Firebase");
      expect(container.textContent).toContain("Nothing is kept on this device.");
      expect(container.textContent).not.toMatch(/local mode|local workspace|sign in to sync|cloud sync/i);
    } finally {
      root.unmount();
      document.body.innerHTML = "";
    }
  });

  it.each([
    ["saving", "Saving to Firebase…"],
    ["offline", "Offline: changes are saved when you're back online"],
    ["error", "Not connected to Firebase"],
  ] as const)("shows the %s state", (syncStatus, label) => {
    dashboardFixture.syncStatus = syncStatus;
    const { container, root } = mountShell();

    try {
      expect(container.querySelector("#dashboard-save-status")?.textContent).toBe(label);
    } finally {
      root.unmount();
      document.body.innerHTML = "";
    }
  });

  it("warns while offline and shows a failed save or a stopped connection", () => {
    dashboardFixture.syncStatus = "offline";
    dashboardFixture.lastActionError = "Not saved to Firebase: permission denied";
    dashboardFixture.connectionProblem = "Live updates from Firebase stopped (boom). Reload the page.";
    const { container, root } = mountShell();

    try {
      const alert = container.querySelector('[role="alert"]')?.textContent ?? "";
      expect(alert).toContain("You're offline.");
      expect(alert).toContain("Not saved to Firebase: permission denied");
      expect(alert).toContain("Live updates from Firebase stopped");
    } finally {
      root.unmount();
      document.body.innerHTML = "";
    }
  });

  it("opens and saves a quick capture", async () => {
    const { container, root } = mountShell();

    try {

      const quickCaptureButton = container.querySelector<HTMLButtonElement>('button[aria-label="Open quick capture"]');
      await act(async () => {
        quickCaptureButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });

      const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
      const textarea = dialog?.querySelector<HTMLTextAreaElement>("textarea");
      expect(dialog?.textContent).toContain("Quick Capture");
      expect(textarea).toBeTruthy();

      await act(async () => {
        const valueSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
        valueSetter?.call(textarea, "A captured idea");
        textarea?.dispatchEvent(new Event("input", { bubbles: true }));
        await Promise.resolve();
      });

      const saveButton = Array.from(dialog?.querySelectorAll("button") ?? [])
        .find((button) => button.textContent === "Save");
      expect(saveButton?.disabled).toBe(false);

      await act(async () => {
        saveButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });

      expect(dashboardFixture.runQuickCapture).toHaveBeenCalledWith(expect.objectContaining({
        text: "A captured idea",
      }));
    } finally {
      root.unmount();
      document.body.innerHTML = "";
    }
  });

  it("shows user profile and sign-out control when signed in", () => {
    const { container, root } = mountShell();

    try {
      expect(container.textContent).toContain("Developer");
      expect(container.textContent).toContain("dev@example.com");
      expect(container.textContent).toContain("Sign out");
    } finally {
      root.unmount();
      document.body.innerHTML = "";
    }
  });

  it("calls signOut when sign-out button is clicked", () => {
    const { container, root } = mountShell();

    try {
      const signOutButton = Array.from(container.querySelectorAll("button")).find((button) =>
        button.textContent?.includes("Sign out"),
      ) as HTMLButtonElement | undefined;

      expect(signOutButton).toBeTruthy();
      act(() => {
        signOutButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(authFixture.signOut).toHaveBeenCalledTimes(1);
    } finally {
      root.unmount();
      document.body.innerHTML = "";
    }
  });
});
