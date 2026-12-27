import { createServer } from 'node:http';
import { createApp } from './app';
import { HOST, readConfig } from './config';
import { ENDPOINTS } from './handlers';
import { createFeedbackEndpoint, FEEDBACK_STORE } from './feedback';
import { closeLocalBlobs, getStore, localBlobsReady, openLocalBlobs } from './localBlobs';

const mode = process.argv[2];

function main(): void {
  if (mode === '--preflight') {
    // Reaching this line proves the bundle loads. No configuration is needed.
    console.log('GC_API_PREFLIGHT=PASS');
    return;
  }

  const config = readConfig(process.env);
  if (mode === '--check-config' || !config.ok) {
    console.log(Object.entries(config.checks).map(([name, ok]) => `${name}=${ok ? 1 : 0}`).join(' '));
    console.log(`GC_API_CONFIG_READY=${config.ok ? 1 : 0}`);
    process.exitCode = config.ok ? 0 : 1;
    return;
  }

  // transcribe.mts reads its key through this platform global.
  (globalThis as any).Netlify ??= { env: { get: (name: string) => process.env[name] } };

  openLocalBlobs(config.trialDb);
  const feedback = createFeedbackEndpoint({
    store: getStore({ name: FEEDBACK_STORE }),
    secret: config.feedbackSecret,
  });
  const endpoints = new Map(ENDPOINTS);
  endpoints.set('/api/feedback', feedback);
  const server = createServer(createApp({ secret: config.secret, endpoints, ready: localBlobsReady }));
  server.requestTimeout = 100_000;
  server.listen(config.port, HOST, () => {
    console.log(`GC_API=LISTENING host=${HOST} port=${config.port}`);
    console.log(`GC_FEEDBACK=${config.feedbackSecret ? 'ON' : 'OFF'}`);
  });
  feedback.start();

  const stop = () => {
    feedback.stop();
    server.close(() => { closeLocalBlobs(); process.exit(0); });
    server.closeIdleConnections();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main();
