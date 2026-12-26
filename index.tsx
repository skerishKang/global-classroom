import React from 'react';
import ReactDOM from 'react-dom/client';
import * as Sentry from '@sentry/react';
import App from './App';
import './index.css';

import { TRANSLATIONS, applyUiLanguage, readUiLanguage } from './constants';

applyUiLanguage(readUiLanguage());
const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const sentryDsn = import.meta.env.VITE_SENTRY_DSN;
if (sentryDsn) {
  Sentry.init({
    dsn: sentryDsn,
    environment: import.meta.env.MODE,
    tracesSampleRate: 0,
  });
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <Sentry.ErrorBoundary
      fallback={({ resetError }) => {
        const t = TRANSLATIONS[document.documentElement.lang] ?? TRANSLATIONS[readUiLanguage()];
        return (
          <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
            <div className="max-w-md w-full bg-white border border-red-200 rounded-xl shadow-sm p-6">
              <div className="text-sm font-bold text-red-700">{t.screen.crash}</div>
              <div className="mt-2 text-xs text-gray-500">{t.screen.crashHint}</div>
              <div className="mt-4 flex gap-2">
                <button
                  onClick={resetError}
                  className="px-4 py-2 rounded-lg bg-red-600 text-white text-sm font-bold hover:bg-red-700 transition-colors"
                >
                  {t.summaryRetry}
                </button>
                <button
                  onClick={() => window.location.reload()}
                  className="px-4 py-2 rounded-lg bg-gray-100 text-gray-700 text-sm font-bold hover:bg-gray-200 transition-colors"
                >
                  {t.screen.reload}
                </button>
              </div>
            </div>
          </div>
        );
      }}
    >
      <App />
    </Sentry.ErrorBoundary>
  </React.StrictMode>
);