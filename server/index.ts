import { createServer } from 'node:http';
import { createApp } from './app';
import { attachLiveUpgrade } from './liveUpgrade';
import { HOST, readConfig } from './config';
import { ENDPOINTS } from './handlers';
import { createFeedbackEndpoint, FEEDBACK_STORE } from './feedback';
import { closeLocalBlobs, getStore, localBlobsReady, localDatabase, openLocalBlobs } from './localBlobs';
import { runPersonaCli } from './personaCli';
import { openPersonaKeys } from './personaKeys';
import { createPersonaEndpoints } from './personaRoutes';
import { createMemberTier } from './memberTier';
import { createMembershipEndpoint, createTierGate } from './tierGate';

const mode = process.argv[2];

function main(): void {
  if (mode === '--preflight') {
    // Reaching this line proves the bundle loads. No configuration is needed.
    console.log('GC_API_PREFLIGHT=PASS');
    return;
  }

  if (mode === '--persona-key') {
    // Operator tool only: it never starts the server.
    process.exitCode = runPersonaCli(process.argv.slice(3));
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
  const personaStore = openPersonaKeys(localDatabase()!);
  const persona = createPersonaEndpoints(personaStore);
  const feedback = createFeedbackEndpoint({
    store: getStore({ name: FEEDBACK_STORE }),
    secret: config.feedbackSecret,
  });
  const memberTier = createMemberTier({ key: config.tierKey, log: (line) => console.error(line) });
  const tierGate = createTierGate({
    enabled: config.tierGate,
    tierOf: (account, clientHost) => memberTier.lookup(account, clientHost),
    personaActive: (keyId, subject) => personaStore.check(keyId, subject),
  });
  const endpoints = new Map(ENDPOINTS);
  endpoints.set('/api/feedback', feedback);
  endpoints.set('/api/membership', createMembershipEndpoint(tierGate));
  endpoints.set('/api/_internal/persona-login', { run: (request) => persona.login(request) });
  endpoints.set('/api/_internal/persona-check', { run: (request) => persona.check(request) });
  const server = createServer(createApp({ secret: config.secret, endpoints, ready: localBlobsReady, tierGate }));
  const live = attachLiveUpgrade(server, { secret: config.secret, personaStore });
  server.requestTimeout = 100_000;
  // 앞의 통로가 쉬는 연결을 90초쯤 다시 쓰므로, 서버가 5초 만에 먼저 닫으면
  // 그 순간의 요청이 끊긴다. 그보다 길게 유지한다.
  server.keepAliveTimeout = 120_000;
  server.listen(config.port, HOST, () => {
    console.log(`GC_API=LISTENING host=${HOST} port=${config.port}`);
    console.log(`GC_FEEDBACK=${config.feedbackSecret ? 'ON' : 'OFF'}`);
    console.log(`GC_TIER_GATE=${config.tierGate ? (config.tierKeyReady ? 'ON' : 'ON_NO_KEY') : 'OFF'}`);
  });
  feedback.start();

  let stopping = false;
  let idleTimer: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    live.close();
    feedback.stop();
    server.close(() => {
      if (idleTimer) clearInterval(idleTimer);
      closeLocalBlobs();
      process.exit(0);
    });
    server.closeIdleConnections();
    // 처리 중인 요청은 끝까지 답하게 두고, 답을 마치고 쉬게 된 연결만 0.25초마다 닫는다.
    // 120초 유지 시간이 그대로 남으면 서버가 꺼지지 않는다.
    idleTimer = setInterval(() => server.closeIdleConnections(), 250);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main();
