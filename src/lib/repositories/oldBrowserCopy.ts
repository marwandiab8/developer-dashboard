"use client";

import { collection, doc, serverTimestamp, setDoc } from "firebase/firestore";
import { getFirebaseClient } from "../firebase/client";
import { STORAGE_KEY } from "../constants";

// Until November 2026 the dashboard also kept a copy of everything in the browser
// (localStorage under `developer-dashboard:data:v1…`, plus Firestore's IndexedDB cache).
// The dashboard now reads and writes Firebase only. The first time a signed-in browser
// loads this version, whatever the old copy held is filed in Firebase under
// users/{uid}/oldBrowserCopies (never shown, never merged; kept only in case something
// in it never reached Firebase) and then removed from the browser.

// Characters per Firestore document: one character is at most 3 bytes in UTF-8, so a
// part stays well under the 1 MiB document limit.
const PART_LENGTH = 250_000;

const isOldDashboardKey = (key: string) => key === STORAGE_KEY || key.startsWith(`${STORAGE_KEY}:`);

export const readOldBrowserCopy = (storage: Storage): Record<string, string> | null => {
  const entries: Record<string, string> = {};
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key && isOldDashboardKey(key)) {
      entries[key] = storage.getItem(key) ?? "";
    }
  }
  return Object.keys(entries).length > 0 ? entries : null;
};

export const splitIntoParts = (text: string, partLength = PART_LENGTH): string[] => {
  const parts: string[] = [];
  for (let start = 0; start < text.length; start += partLength) {
    parts.push(text.slice(start, start + partLength));
  }
  return parts.length > 0 ? parts : [""];
};

const deleteDatabase = (name: string) =>
  new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    // A tab still running the old version holds the database open; the browser
    // finishes the delete once that tab closes.
    request.onblocked = () => resolve();
  });

// Firestore's old offline cache (IndexedDB databases named "firestore/…"). Firebase
// sign-in keeps its own database, which is left alone so the browser stays signed in.
export const deleteOldFirestoreCache = async () => {
  if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") return;
  try {
    const databases = await indexedDB.databases();
    await Promise.all(
      databases
        .map((database) => database.name ?? "")
        .filter((name) => name.startsWith("firestore/"))
        .map(deleteDatabase),
    );
  } catch {
    // Best effort: the cache is no longer read either way.
  }
};

let running: Promise<void> | null = null;

/** Files this browser's old dashboard copy in Firebase, then removes it from the browser. */
export const moveOldBrowserCopyToFirebase = (uid: string): Promise<void> => {
  if (running) return running;
  running = (async () => {
    await deleteOldFirestoreCache();

    let storage: Storage;
    try {
      storage = window.localStorage;
    } catch {
      return;
    }
    const entries = readOldBrowserCopy(storage);
    if (!entries) return;

    const { db } = getFirebaseClient();
    const copyId = doc(collection(db, "users", uid, "oldBrowserCopies")).id;
    const parts = splitIntoParts(JSON.stringify(entries));
    for (let index = 0; index < parts.length; index += 1) {
      await setDoc(doc(db, "users", uid, "oldBrowserCopies", parts.length === 1 ? copyId : `${copyId}-${index + 1}`), {
        copyId,
        part: index + 1,
        parts: parts.length,
        keys: Object.keys(entries),
        browser: typeof navigator === "undefined" ? "" : navigator.userAgent.slice(0, 300),
        content: parts[index],
        savedAt: serverTimestamp(),
      });
    }

    // Only once every part is in Firebase.
    Object.keys(entries).forEach((key) => storage.removeItem(key));
  })().catch(() => {
    // Left in place; tried again on the next page load.
  }).finally(() => {
    running = null;
  });
  return running;
};
