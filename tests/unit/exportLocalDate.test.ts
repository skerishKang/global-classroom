import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { localDateStamp, localTimeStamp } from '../../utils/localDate';
import { exportToDocs } from '../../utils/googleDocs';
import { backupToDrive } from '../../utils/googleDrive';
import { createCourseWork } from '../../utils/googleClassroom';
import { downloadBackupLocally, downloadTranscriptLocally } from '../../utils/fileExport';

// 08:34 on Dec 25 in Seoul, still Dec 24 in UTC and in New York.
const MORNING_IN_SEOUL = new Date('2026-12-24T23:34:35.935Z');
const originalTz = process.env.TZ;
const useTimeZone = (tz: string) => { process.env.TZ = tz; };

beforeEach(() => {
    vi.useFakeTimers({ now: MORNING_IN_SEOUL, toFake: ['Date'] });
});

afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const stubGoogle = () => {
    const names: string[] = [];
    const bodies: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.body instanceof FormData) {
            const metadata = JSON.parse(await (init.body.get('metadata') as Blob).text());
            const file = init.body.get('file') as Blob;
            bodies.push({ name: metadata.name, text: await file.text() });
        } else if (init?.method === 'POST') {
            const body = JSON.parse(String(init.body));
            bodies.push(body);
            if (body.name) names.push(body.name);
        }
        return new Response(JSON.stringify({ id: 'id-1', documentId: 'doc-1', files: [] }), { status: 200 });
    }));
    return { names, bodies };
};

describe('local date names', () => {
    test.each([
        ['Asia/Seoul', '2026-12-25', '2026-12-25T08-34-35-935'],
        ['UTC', '2026-12-24', '2026-12-24T23-34-35-935'],
        ['America/New_York', '2026-12-24', '2026-12-24T18-34-35-935'],
        ['Asia/Kolkata', '2026-12-25', '2026-12-25T05-04-35-935'],
    ])('%s', (tz, day, time) => {
        useTimeZone(tz);
        expect(localDateStamp(MORNING_IN_SEOUL)).toBe(day);
        expect(localTimeStamp(MORNING_IN_SEOUL)).toBe(time);
    });

    test('the local new year is used, not the UTC one', () => {
        useTimeZone('Asia/Seoul');
        expect(localDateStamp(new Date('2026-12-31T15:00:00Z'))).toBe('2027-01-01');
    });

    test('time names are fixed width, so sorting them sorts by time', () => {
        useTimeZone('Asia/Seoul');
        const names = ['2026-01-02T00:03:04.005Z', '2026-01-02T01:03:04.050Z', '2026-10-12T13:14:15.678Z']
            .map((iso) => localTimeStamp(new Date(iso)));
        expect(new Set(names.map((n) => n.length))).toEqual(new Set([23]));
        expect([...names].sort()).toEqual(names);
    });
});

describe('exports are named after the local date', () => {
    beforeEach(() => useTimeZone('Asia/Seoul'));

    test('Docs title and heading', async () => {
        const { bodies } = stubGoogle();
        expect((await exportToDocs('token', [])).title).toBe('Global Classroom Notes - 2026-12-25');
        expect(bodies[1].requests[0].insertText.text).toContain('Translation Notes - 2026-12-25');
    });

    test('Drive folders; the machine-readable createdAt stays in UTC', async () => {
        const { names, bodies } = stubGoogle();
        await backupToDrive('token', [], { includeAudio: false });
        expect(names).toEqual(['Global Classroom', '2026-12-25', 'Session_2026-12-25T08-34-35-935']);
        const transcript = JSON.parse(bodies.find((b) => b.name === 'transcript.json').text);
        expect(transcript).toMatchObject({ date: '2026-12-25', createdAt: '2026-12-24T23:34:35.935Z' });
    });

    test('Classroom title', async () => {
        const { bodies } = stubGoogle();
        await createCourseWork('token', 'course-1', []);
        expect(bodies[0].title).toBe('Translation Notes 2026-12-25');
    });

    test('downloaded files', () => {
        const downloads: string[] = [];
        vi.stubGlobal('document', {
            createElement: () => ({ click() { downloads.push((this as any).download); } }),
            body: { appendChild: () => {}, removeChild: () => {} },
        });
        downloadTranscriptLocally([]);
        downloadBackupLocally([]);
        expect(downloads).toEqual([
            'GlobalClassroom_Transcript_2026-12-25T08-34-35-935.txt',
            'GlobalClassroom_Backup_2026-12-25T08-34-35-935.json',
        ]);
    });
});
