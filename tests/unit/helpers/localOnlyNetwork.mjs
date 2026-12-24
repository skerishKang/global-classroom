// Preloaded into the API server under test: no connection may leave this machine.
import net from 'node:net';

const LOCAL = new Set(['127.0.0.1', '::1', 'localhost']);
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guarded(...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof options === 'object' ? options.host ?? 'localhost' : typeof args[1] === 'string' ? args[1] : 'localhost';
  if (!LOCAL.has(host)) throw new Error(`outbound connection blocked: ${host}`);
  return connect.apply(this, args);
};

// transcribe.mts calls a fixed provider URL; point it at the local fake.
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => realFetch(
  typeof input === 'string' ? input.replace('https://api.groq.com', process.env.GROQ_BASE_URL) : input, init,
);
