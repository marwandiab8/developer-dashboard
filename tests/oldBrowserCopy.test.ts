import { beforeEach, describe, expect, it, vi } from "vitest";

const firestore = vi.hoisted(() => ({
  collection: vi.fn((...segments: unknown[]) => ({ path: segments.slice(1).join("/") })),
  doc: vi.fn((...segments: unknown[]) => {
    if (segments.length === 1) return { id: "copy-1" };
    return { path: segments.slice(1).join("/") };
  }),
  setDoc: vi.fn(async () => undefined),
  serverTimestamp: vi.fn(() => "server-time"),
}));

vi.mock("firebase/firestore", () => firestore);
vi.mock("../src/lib/firebase/client", () => ({
  getFirebaseClient: () => ({ db: { name: "db" } }),
}));

import {
  moveOldBrowserCopyToFirebase,
  readOldBrowserCopy,
  splitIntoParts,
} from "../src/lib/repositories/oldBrowserCopy";

describe("old browser copy", () => {
  beforeEach(() => {
    localStorage.clear();
    firestore.setDoc.mockReset();
    firestore.setDoc.mockResolvedValue(undefined);
  });

  it("finds only the old dashboard copy, not other settings", () => {
    localStorage.setItem("developer-dashboard:data:v1", "{\"projects\":[]}");
    localStorage.setItem("developer-dashboard:data:v1:migration-backup", "backup");
    localStorage.setItem("developer-dashboard:quick-capture:v1", "prefs");
    localStorage.setItem("something-else", "x");

    expect(readOldBrowserCopy(localStorage)).toEqual({
      "developer-dashboard:data:v1": "{\"projects\":[]}",
      "developer-dashboard:data:v1:migration-backup": "backup",
    });
  });

  it("returns nothing when there is no old copy", () => {
    localStorage.setItem("developer-dashboard:quick-capture:v1", "prefs");
    expect(readOldBrowserCopy(localStorage)).toBeNull();
  });

  it("splits long copies into parts that fit a Firestore document", () => {
    expect(splitIntoParts("abcdefg", 3)).toEqual(["abc", "def", "g"]);
    expect(splitIntoParts("", 3)).toEqual([""]);
  });

  it("files the old copy in Firebase, then removes it from the browser", async () => {
    localStorage.setItem("developer-dashboard:data:v1", "{\"projects\":[1]}");
    localStorage.setItem("developer-dashboard:data:v1:state", "marker");
    localStorage.setItem("developer-dashboard:quick-capture:v1", "prefs");

    await moveOldBrowserCopyToFirebase("owner-1");

    expect(firestore.setDoc).toHaveBeenCalledTimes(1);
    expect(firestore.setDoc).toHaveBeenCalledWith(
      { path: "users/owner-1/oldBrowserCopies/copy-1" },
      expect.objectContaining({
        copyId: "copy-1",
        part: 1,
        parts: 1,
        keys: ["developer-dashboard:data:v1", "developer-dashboard:data:v1:state"],
        content: JSON.stringify({
          "developer-dashboard:data:v1": "{\"projects\":[1]}",
          "developer-dashboard:data:v1:state": "marker",
        }),
        savedAt: "server-time",
      }),
    );
    expect(localStorage.getItem("developer-dashboard:data:v1")).toBeNull();
    expect(localStorage.getItem("developer-dashboard:data:v1:state")).toBeNull();
    expect(localStorage.getItem("developer-dashboard:quick-capture:v1")).toBe("prefs");
  });

  it("keeps the old copy in the browser when Firebase refuses it, to try again later", async () => {
    localStorage.setItem("developer-dashboard:data:v1", "{}");
    firestore.setDoc.mockRejectedValueOnce(new Error("offline"));

    await moveOldBrowserCopyToFirebase("owner-1");

    expect(localStorage.getItem("developer-dashboard:data:v1")).toBe("{}");
  });

  it("does nothing when the browser has no old copy", async () => {
    await moveOldBrowserCopyToFirebase("owner-1");
    expect(firestore.setDoc).not.toHaveBeenCalled();
  });
});
