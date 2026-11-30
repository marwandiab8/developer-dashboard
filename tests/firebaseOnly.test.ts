import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "firebase/auth";
import type { DashboardData } from "../src/lib/models";
import type { DashboardRepository, SnapshotMeta } from "../src/lib/repositories/types";
import { seedDashboardData } from "../src/lib/seed";

// The dashboard is one site whose data lives only in Firebase: nothing renders before
// sign-in, the first view is Firebase's answer, every change goes to Firebase, and
// nothing is written to the browser's storage.

const authFixture = vi.hoisted(() => ({
  status: "authenticated" as "loading" | "authenticated" | "unauthenticated",
  user: { uid: "owner-1", displayName: "Owner", email: "owner@example.com" } as unknown as User | null,
  lastError: null as string | null,
  signInWithGoogle: vi.fn(async () => undefined),
  signOut: vi.fn(async () => undefined),
}));

const repositoryFixture = vi.hoisted(() => ({
  onChange: null as null | ((data: DashboardData, meta: SnapshotMeta) => void),
  onError: null as null | ((error: unknown) => void),
  applyAction: vi.fn(async () => undefined),
  unsubscribe: vi.fn(),
  create: vi.fn(),
}));

const moveOldBrowserCopyMock = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("../src/lib/auth/useAuth", () => ({ useAuth: () => authFixture }));
vi.mock("../src/lib/repositories/oldBrowserCopy", () => ({
  moveOldBrowserCopyToFirebase: moveOldBrowserCopyMock,
}));
vi.mock("../src/lib/repositories/firestoreAdapter", () => ({
  createFirestoreRepository: repositoryFixture.create,
}));

import { SignInGate } from "../src/components/SignInGate";
import {
  DashboardProvider,
  useDashboard,
  type DashboardContextValue,
} from "../src/lib/repositories/repositoryContext";

const fakeRepository = (): DashboardRepository => ({
  load: vi.fn(),
  save: vi.fn(),
  applyAction: repositoryFixture.applyAction,
  subscribe: (onChange, onError) => {
    repositoryFixture.onChange = onChange;
    repositoryFixture.onError = onError ?? null;
    return repositoryFixture.unsubscribe;
  },
  hasData: vi.fn(),
  getCounts: vi.fn(),
  getMigrationState: vi.fn(),
  setMigrationState: vi.fn(),
  importData: vi.fn(),
  exportData: vi.fn(),
});

let container: HTMLDivElement;
let root: Root;
let dashboard: DashboardContextValue | null = null;

function Probe() {
  const value = useDashboard();
  useEffect(() => {
    dashboard = value;
  });
  return createElement("ul", null, value.data.projects.map((project) =>
    createElement("li", { key: project.id }, project.title)));
}

const render = async (element: ReturnType<typeof createElement>) => {
  await act(async () => {
    root.render(element);
    await Promise.resolve();
  });
};

const renderDashboard = () =>
  render(createElement(SignInGate, null, createElement(DashboardProvider, null, createElement(Probe))));

const firebaseSends = async (data: DashboardData, fromServer = true) => {
  await act(async () => {
    repositoryFixture.onChange?.(data, { fromServer });
    await Promise.resolve();
  });
};

const firebaseData = (title = "From Firebase") => {
  const data = seedDashboardData();
  data.projects = [{ ...data.projects[0], title }];
  return data;
};

beforeEach(() => {
  authFixture.status = "authenticated";
  authFixture.user = { uid: "owner-1", displayName: "Owner", email: "owner@example.com" } as unknown as User;
  authFixture.lastError = null;
  authFixture.signInWithGoogle.mockClear();
  repositoryFixture.onChange = null;
  repositoryFixture.onError = null;
  repositoryFixture.applyAction.mockReset();
  repositoryFixture.applyAction.mockResolvedValue(undefined);
  repositoryFixture.unsubscribe.mockClear();
  repositoryFixture.create.mockReset();
  repositoryFixture.create.mockImplementation(async () => fakeRepository());
  moveOldBrowserCopyMock.mockClear();
  dashboard = null;
  localStorage.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("sign-in gate", () => {
  it("shows only a sign-in page to a signed-out visitor", async () => {
    authFixture.status = "unauthenticated";
    authFixture.user = null;
    await renderDashboard();

    expect(container.textContent).toContain("Sign in to open your dashboard");
    expect(container.textContent).not.toMatch(/local mode|local workspace/i);
    expect(repositoryFixture.create).not.toHaveBeenCalled();

    const button = Array.from(container.querySelectorAll("button"))
      .find((entry) => entry.textContent === "Sign in with Google");
    await act(async () => {
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(authFixture.signInWithGoogle).toHaveBeenCalledTimes(1);
  });

  it("shows the sign-in error", async () => {
    authFixture.status = "unauthenticated";
    authFixture.user = null;
    authFixture.lastError = "Google sign-in was blocked.";
    await renderDashboard();

    expect(container.querySelector('[role="alert"]')?.textContent).toBe("Google sign-in was blocked.");
  });

  it("waits while sign-in is being checked", async () => {
    authFixture.status = "loading";
    authFixture.user = null;
    await renderDashboard();

    expect(container.textContent).toContain("Checking sign-in…");
    expect(repositoryFixture.create).not.toHaveBeenCalled();
  });
});

describe("Firebase-only dashboard data", () => {
  it("shows nothing until Firebase itself answers, not an empty in-memory cache", async () => {
    await renderDashboard();
    expect(repositoryFixture.create).toHaveBeenCalledWith("owner-1");
    expect(container.textContent).toContain("Loading your dashboard…");

    await firebaseSends({ ...firebaseData(), projects: [] }, false);
    expect(container.textContent).toContain("Loading your dashboard…");

    await firebaseSends(firebaseData("Real project"));
    expect(container.textContent).toContain("Real project");
    expect(dashboard?.syncStatus).toBe("synced");
    expect(moveOldBrowserCopyMock).toHaveBeenCalledWith("owner-1");
  });

  it("saves each change to Firebase and writes nothing to browser storage", async () => {
    await renderDashboard();
    await firebaseSends(firebaseData());
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    await act(async () => {
      await dashboard?.createProject("New project", "Why it exists");
    });

    expect(container.textContent).toContain("New project");
    expect(repositoryFixture.applyAction).toHaveBeenCalledTimes(1);
    expect(repositoryFixture.applyAction).toHaveBeenCalledWith(
      expect.objectContaining({ type: "project_upsert" }),
      expect.objectContaining({ type: "project_created" }),
      undefined,
    );
    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    setItem.mockRestore();
  });

  it("goes back to what Firebase has when a save fails", async () => {
    await renderDashboard();
    await firebaseSends(firebaseData("Kept in Firebase"));
    repositoryFixture.applyAction.mockRejectedValueOnce(new Error("permission denied"));

    await act(async () => {
      await dashboard?.createProject("Never saved", "A purpose");
    });

    expect(container.textContent).toContain("Kept in Firebase");
    expect(container.textContent).not.toContain("Never saved");
    expect(dashboard?.lastActionError).toBe("Not saved to Firebase: permission denied");
  });

  it("reports offline once Firebase can't be reached after loading", async () => {
    await renderDashboard();
    await firebaseSends(firebaseData());
    await firebaseSends(firebaseData(), false);

    expect(dashboard?.syncStatus).toBe("offline");
  });

  it("offers to try again when the first load fails", async () => {
    await renderDashboard();
    await act(async () => {
      repositoryFixture.onError?.(new Error("Missing or insufficient permissions."));
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Couldn't open your dashboard");
    expect(container.textContent).toContain("Missing or insufficient permissions.");

    const retry = Array.from(container.querySelectorAll("button"))
      .find((entry) => entry.textContent === "Try again");
    await act(async () => {
      retry?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(repositoryFixture.create).toHaveBeenCalledTimes(2);
    expect(repositoryFixture.unsubscribe).toHaveBeenCalled();

    await firebaseSends(firebaseData("Loaded on retry"));
    expect(container.textContent).toContain("Loaded on retry");
  });

  it("says when live updates stop after loading", async () => {
    await renderDashboard();
    await firebaseSends(firebaseData());
    await act(async () => {
      repositoryFixture.onError?.(new Error("network gone"));
      await Promise.resolve();
    });

    expect(dashboard?.syncStatus).toBe("error");
    expect(dashboard?.connectionProblem).toContain("network gone");
  });
});
