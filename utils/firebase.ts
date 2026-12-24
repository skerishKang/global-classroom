import { initializeApp } from 'firebase/app';
import { getFirestore, Firestore } from 'firebase/firestore';

// Firestore is used only by live sharing (hooks/useLiveSharing.ts).
// Nothing in this file signs anyone in: sign-in is PADIEM (server-issued gc_session),
// and no Firebase Auth, anonymous session or user-profile document is touched any more.

const firebaseConfig = {
  apiKey: "AIzaSyCGsYx0VAqEuNdY9SrHgj9WvX3nXqUZrYc",
  authDomain: "global-classroom-b4322.firebaseapp.com",
  projectId: "global-classroom-b4322",
  storageBucket: "global-classroom-b4322.firebasestorage.app",
  messagingSenderId: "322060753872",
  appId: "1:322060753872:web:4356b6646ccc324f15f7d5",
  measurementId: "G-4WPH84VZ32"
};

const app = initializeApp(firebaseConfig);

let firestoreInstance: Firestore | null = null;

export const getAppFirestore = (): Firestore => {
  if (!firestoreInstance) {
    firestoreInstance = getFirestore(app);
  }
  return firestoreInstance;
};

export default app;
