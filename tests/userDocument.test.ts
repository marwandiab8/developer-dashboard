import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  docMock,
  getDocMock,
  getFirebaseClientMock,
  setDocMock,
} = vi.hoisted(() => ({
  docMock: vi.fn(() => ({ path: "users/owner" })),
  getDocMock: vi.fn(),
  getFirebaseClientMock: vi.fn(),
  setDocMock: vi.fn(),
}));

vi.mock("firebase/firestore", () => ({
  doc: docMock,
  getDoc: getDocMock,
  serverTimestamp: () => "server-timestamp",
  setDoc: setDocMock,
}));

vi.mock("../src/lib/firebase/client", () => ({
  getFirebaseClient: getFirebaseClientMock,
}));

import {
  mapUserDocumentPayload,
  upsertUserDocument,
} from "../src/lib/firebase/userDocument";

describe("user document mapping", () => {
  const db = {};
  const auth: {
    currentUser: null | {
      uid: string;
      displayName: string;
      email: string;
      photoURL: string | null;
    };
  } = {
    currentUser: null,
  };

  beforeEach(() => {
    docMock.mockClear();
    getDocMock.mockReset();
    getDocMock.mockResolvedValue({
      exists: () => false,
      data: () => ({}),
    });
    setDocMock.mockReset();
    setDocMock.mockResolvedValue(undefined);
    getFirebaseClientMock.mockReset();
    auth.currentUser = {
      uid: "owner",
      displayName: "Developer",
      email: "dev@example.com",
      photoURL: null,
    };
    getFirebaseClientMock.mockReturnValue({ auth, db });
  });

  it("preserves existing createdAt and merges default settings", () => {
    const existing = {
      createdAt: { seconds: 1732800 },
      settings: {
        preferredTheme: "dark",
      },
    };

    const payload = mapUserDocumentPayload({
      displayName: "Developer",
      email: "dev@example.com",
      photoURL: "https://example.com/photo.jpg",
      existing,
    });

    expect(payload.displayName).toBe("Developer");
    expect(payload.email).toBe("dev@example.com");
    expect(payload.photoURL).toBe("https://example.com/photo.jpg");
    expect(payload.createdAt).toBe(existing.createdAt);
    expect(payload.settings).toMatchObject({
      preferredLocale: "en-CA",
      preferredTheme: "dark",
    });
    expect(payload.schemaVersion).toBe(2);
  });

  it("does not write the old user document when authentication changes during its read", async () => {
    let releaseRead: (snapshot: { exists: () => boolean; data: () => object }) => void = () => undefined;
    getDocMock.mockImplementation(() => new Promise((resolve) => {
      releaseRead = resolve;
    }));

    const upsert = upsertUserDocument("owner");
    await Promise.resolve();
    await Promise.resolve();
    expect(getDocMock).toHaveBeenCalledTimes(1);

    auth.currentUser = {
      uid: "new-owner",
      displayName: "Other account",
      email: "other@example.com",
      photoURL: null,
    };
    releaseRead({
      exists: () => false,
      data: () => ({}),
    });
    await upsert;

    expect(setDocMock).not.toHaveBeenCalled();
  });
});
