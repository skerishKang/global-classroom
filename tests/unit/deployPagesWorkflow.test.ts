import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

const source = readFileSync(path.resolve(import.meta.dirname, '../../.github/workflows/deploy-pages.yml'), 'utf8').replace(/\r/g, '');
const lines = source.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');

describe('Pages deploy workflow', () => {
  test('runs on pushes to the two deployed branches only, never for a pull request', () => {
    expect(lines).toContain('on:\n  push:\n    branches: [main, auth-preview]\n\n');
    expect(lines).not.toMatch(/pull_request|workflow_run|workflow_dispatch|issue_comment/);
  });

  test('has read access only and pins every action to a commit', () => {
    expect(lines.match(/permissions:\n(?: +.*\n)+/g)).toEqual(['permissions:\n  contents: read\n']);
    const uses = [...lines.matchAll(/uses: (\S+)/g)].map((match) => match[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) expect(action).toMatch(/@[0-9a-f]{40}$/);
  });

  test('checks run before the deploy, and only the deploy step gets the credentials', () => {
    const order = ['npm ci', 'npm run lint', 'npm run test:unit', 'npm run build:pages', 'npm install', 'pages deploy dist']
      .map((command) => lines.indexOf(command));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(0);
    const [before, deploy] = lines.split('- name: Deploy\n');
    expect(before).not.toContain('secrets.');
    expect(deploy.match(/secrets\.\w+/g)).toEqual(['secrets.CLOUDFLARE_API_TOKEN', 'secrets.CLOUDFLARE_ACCOUNT_ID']);
  });
});
