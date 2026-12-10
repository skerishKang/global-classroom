/**
 * Firebase dependency contract (#37, narrowed by the PADIEM sign-in cutover).
 *
 * Sign-in is PADIEM now, so Firebase Auth is no longer used anywhere. The only
 * remaining Firebase surface is Firestore live sharing. This test locks that API
 * surface — both as a type check (it will not compile if a future firebase
 * resolution drops or renames any of these exports) and as runtime presence of
 * the entry points the app actually calls. No production Firebase code is
 * touched and no network call is made: the app is initialized with local
 * fixture configuration only.
 */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import {
    getFirestore,
    doc,
    collection,
    onSnapshot,
    runTransaction,
    setDoc,
    updateDoc,
    deleteDoc,
    type Firestore,
} from 'firebase/firestore';

const requiredFunctions: Record<string, Function> = {
    initializeApp,
    getApps,
    getApp,
    // Firestore contract (hooks/useLiveSharing.ts — #33 territory, API only)
    getFirestore,
    doc,
    collection,
    onSnapshot,
    runTransaction,
    setDoc,
    updateDoc,
    deleteDoc,
};

describe('firebase dependency contract (#37)', () => {
  test('every Firestore entry point the app uses still exists', () => {
    for (const [name, fn] of Object.entries(requiredFunctions)) {
      expect(typeof fn, name).toBe('function');
    }
  });

  test('local fixture initialization keeps Firestore types resolvable', () => {
    // Fake config: initializeApp is local-only, nothing contacts production.
    const app: FirebaseApp = initializeApp({
        apiKey: 'contract-test-key',
        projectId: 'contract-test',
        appId: '1:0:web:contract',
    }, 'dependency-contract-test');
    expect(app.name).toBe('dependency-contract-test');

    const db: Firestore = getFirestore(app);
    expect(db).toBeTruthy();

    // The Firestore reference helpers used by live sharing must accept the
    // resolved shapes (compile-time proof that signatures survived the bump).
    const roomRef = doc(collection(db, 'rooms'), 'room-1');
    expect(roomRef.id).toBe('room-1');
    expect(typeof onSnapshot).toBe('function');
    expect(typeof runTransaction).toBe('function');
  });

  test('Firebase Auth and profile documents are gone from the app', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const source = readFileSync(path.join(root, 'utils/firebase.ts'), 'utf8');
    expect(source).not.toMatch(/firebase\/auth/);
    expect(source).not.toMatch(/signInAnonymously|signInWithEmailAndPassword|createUserWithEmailAndPassword|signOut|getAuth/);
    expect(source).not.toMatch(/getUserProfile|saveUserProfile|"users"/);
  });
});
