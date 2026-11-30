import { initializeApp, getApps, getApp, type FirebaseApp } from "firebase/app";
import { getAuth, GoogleAuthProvider, type Auth } from "firebase/auth";
import {
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  type Firestore,
} from "firebase/firestore";

type FirebaseClient = {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  googleProvider: GoogleAuthProvider;
};

export type FirebaseConfig = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
};

// Firebase is the only copy of the dashboard: Firestore keeps what this tab has loaded
// in memory and never writes a copy to the browser's storage.
const FIRESTORE_SETTINGS = {
  experimentalAutoDetectLongPolling: true,
  localCache: memoryLocalCache(),
};

export const readAndValidateFirebaseConfig = (): FirebaseConfig => {
  const config = {
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  };

  const trimmed = {
    apiKey: config.apiKey?.trim() ?? "",
    authDomain: config.authDomain?.trim() ?? "",
    projectId: config.projectId?.trim() ?? "",
    storageBucket: config.storageBucket?.trim() ?? "",
    messagingSenderId: config.messagingSenderId?.trim() ?? "",
    appId: config.appId?.trim() ?? "",
  };

  const missing: string[] = [];
  if (!trimmed.apiKey) {
    missing.push("API Key");
  }
  if (!trimmed.authDomain) {
    missing.push("Auth domain");
  }
  if (!trimmed.projectId) {
    missing.push("Project ID");
  }
  if (!trimmed.storageBucket) {
    missing.push("Storage bucket");
  }
  if (!trimmed.messagingSenderId) {
    missing.push("Messaging sender ID");
  }
  if (!trimmed.appId) {
    missing.push("App ID");
  }

  if (missing.length > 0) {
    throw new Error(`Missing Firebase config keys: ${missing.join(", ")}. Create a browser environment file with the required NEXT_PUBLIC_FIREBASE_* values.`);
  }

  return {
    apiKey: trimmed.apiKey,
    authDomain: trimmed.authDomain,
    projectId: trimmed.projectId,
    storageBucket: trimmed.storageBucket,
    messagingSenderId: trimmed.messagingSenderId,
    appId: trimmed.appId,
  };
};

let cached: FirebaseClient | null = null;
const firebaseErrorCode = (error: unknown): string => {
  if (!error || typeof error !== "object" || !("code" in error)) {
    return "";
  }

  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code.replace(/^firestore\//, "") : "";
};

const isExistingFirestoreWithDifferentSettings = (error: unknown): boolean => {
  if (firebaseErrorCode(error) !== "failed-precondition" || !error || typeof error !== "object") {
    return false;
  }

  const message = "message" in error ? (error as { message?: unknown }).message : "";
  return typeof message === "string"
    && message.includes("initializeFirestore() has already been called with different options");
};

const createFirebaseClient = (): FirebaseClient => {
  const app = getApps().length > 0 ? getApp() : initializeApp(readAndValidateFirebaseConfig());
  // initializeFirestore returns the existing instance when these exact settings
  // were already applied (for example after a client-side module refresh). It
  // must be the first Firestore factory called so settings are never applied
  // after getFirestore() has already created the default instance.
  let db: Firestore;
  try {
    db = initializeFirestore(app, FIRESTORE_SETTINGS);
  } catch (error) {
    if (!isExistingFirestoreWithDifferentSettings(error)) {
      throw error;
    }

    // A Fast Refresh can retain a Firestore instance created by an older
    // module revision. Reuse only this specifically identified instance;
    // every other initialization error remains actionable.
    db = getFirestore(app);
  }
  const auth = getAuth(app);
  const googleProvider = new GoogleAuthProvider();
  googleProvider.setCustomParameters({ prompt: "select_account" });

  return {
    app,
    auth,
    db,
    googleProvider,
  };
};

export function getFirebaseClient(): FirebaseClient {
  if (cached) {
    return cached;
  }

  if (typeof window === "undefined") {
    throw new Error("Firebase client module can only be used in the browser.");
  }

  cached = createFirebaseClient();
  return cached;
}

export const getFirebaseApp = (): FirebaseApp => getFirebaseClient().app;
export const getFirebaseAuth = (): Auth => getFirebaseClient().auth;
export const getFirebaseFirestore = (): Firestore => getFirebaseClient().db;
