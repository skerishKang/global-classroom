import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { WebSocketServer } from 'ws';

const read = (file: string) => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');

test('live server depends directly on the pinned socket implementation; client uses native sockets', () => {
    const manifest = JSON.parse(read('package.json'));
    const lock = JSON.parse(read('package-lock.json')).packages;
    expect(manifest.dependencies.ws).toBe('8.22.0');
    expect(lock[''].dependencies.ws).toBe(manifest.dependencies.ws);
    expect(lock['node_modules/ws'].version).toBe(manifest.dependencies.ws);
    expect(Object.keys(lock).filter(name => /node_modules\/(?:@?firebase)(?:\/|$)/.test(name))).toEqual([]);
    const service = new WebSocketServer({ noServer: true });
    expect(typeof service.handleUpgrade).toBe('function');
    service.close();
    const client = read('utils/liveSharingRoom.ts');
    expect(client).toContain('/api/live-room');
    expect(client).toContain('new WebSocket(');
    expect(client).not.toMatch(/from ['"]ws['"]|getUserProfile|saveUserProfile|signInAnonymously|\bgetAuth\b/);
});
