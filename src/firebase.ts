import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getFirestore,
  connectFirestoreEmulator,
  doc,
  getDocFromServer,
} from 'firebase/firestore';
import {
  getAuth,
  connectAuthEmulator,
} from 'firebase/auth';
import firebaseConfig from '../firebase-applet-config.json';

export const FIREBASE_PROJECT_ID = String(firebaseConfig.projectId || '').trim();
export const REQUIRED_FIRESTORE_DATABASE_ID = 'cekorderidhlookup';
export const CONFIGURED_FIRESTORE_DATABASE_ID = String(
  firebaseConfig.firestoreDatabaseId || ''
).trim();

if (!FIREBASE_PROJECT_ID) {
  throw new Error(
    'Konfigurasi Firebase tidak valid: projectId wajib tersedia di firebase-applet-config.json.'
  );
}

// NEVER silently fall back to "(default)" when targeting the named database.
if (
  !CONFIGURED_FIRESTORE_DATABASE_ID ||
  CONFIGURED_FIRESTORE_DATABASE_ID === '(default)' ||
  CONFIGURED_FIRESTORE_DATABASE_ID !== REQUIRED_FIRESTORE_DATABASE_ID
) {
  throw new Error(
    `Konfigurasi database Firestore tidak valid: wajib menggunakan database bernama "${REQUIRED_FIRESTORE_DATABASE_ID}", bukan "${CONFIGURED_FIRESTORE_DATABASE_ID || '(default)'}".`
  );
}

export const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
export const db = getFirestore(app, CONFIGURED_FIRESTORE_DATABASE_ID);
export const auth = getAuth(app);
export const firebaseClientConfig = firebaseConfig;

let emulatorsConnected = false;
if (
  typeof import.meta !== 'undefined' &&
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_USE_FIREBASE_EMULATORS ===
    'true' &&
  !emulatorsConnected
) {
  try {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
    emulatorsConnected = true;
  } catch {
    // Already connected in hot module context
  }
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}

export interface ConnectionCheckResult {
  reachable: boolean;
  authorized: boolean;
  status: 'ok' | 'unauthenticated' | 'permission_denied' | 'offline' | 'error';
  message: string;
}

/**
 * Separates network reachability from authentication & Firestore permission status.
 * NEVER reports `{ connected: true }` on permission-denied or unauthenticated failures.
 */
export async function checkAuthenticatedFirestoreStatus(): Promise<ConnectionCheckResult> {
  if (!auth.currentUser || auth.currentUser.isAnonymous) {
    return {
      reachable: true,
      authorized: false,
      status: 'unauthenticated',
      message: 'Belum masuk dengan akun terdaftar.',
    };
  }

  try {
    await getDocFromServer(doc(db, 'memberships', auth.currentUser.uid));
    return {
      reachable: true,
      authorized: true,
      status: 'ok',
      message: 'Terhubung dan terotorisasi ke database cekorderidhlookup.',
    };
  } catch (error: unknown) {
    const code = (error as { code?: string })?.code || '';
    const msg = error instanceof Error ? error.message : String(error);

    if (code === 'permission-denied' || msg.includes('Missing or insufficient permissions')) {
      return {
        reachable: true,
        authorized: false,
        status: 'permission_denied',
        message: 'Akses Firestore ditolak oleh aturan keamanan atau keanggotaan tidak aktif.',
      };
    }

    if (code === 'unavailable' || msg.includes('the client is offline')) {
      return {
        reachable: false,
        authorized: false,
        status: 'offline',
        message: 'Koneksi ke server Firestore sedang offline.',
      };
    }

    return {
      reachable: false,
      authorized: false,
      status: 'error',
      message: 'Gagal memeriksa koneksi Firestore.',
    };
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
