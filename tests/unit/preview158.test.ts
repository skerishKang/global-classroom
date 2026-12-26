import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const html = readFileSync('index.html', 'utf8');

function meta(key: string) {
    const tags = html.match(new RegExp(`<meta (name|property)="${key}" content="([^"]+)"`, 'g')) ?? [];
    expect(tags, key).toHaveLength(1);
    return tags[0]!.split('content="')[1]!.slice(0, -1);
}

test('공유 주소와 큰 카드의 그림이 실제 파일과 일치한다', () => {
    const base = 'https://classroom.padiem.net/';
    expect(meta('og:url')).toBe(base);
    expect(meta('og:type')).toBe('website');
    expect(meta('og:title')).toBe('Global Classroom');
    expect(meta('og:description')).toBe(meta('description'));
    expect(meta('twitter:card')).toBe('summary_large_image');
    expect(meta('mobile-web-app-capable')).toBe('yes');
    const image = meta('og:image');
    expect(image).toBe(`${base}classroom-preview.png`);
    const png = readFileSync(`public/${image.slice(base.length)}`);
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
});

test('글꼴은 한 번에 요청하고 화면 기본 글꼴에 한글을 포함한다', () => {
    const links = html.match(/https:\/\/fonts\.googleapis\.com\/css2[^"']+/g) ?? [];
    expect(links).toHaveLength(1);
    const params = new URL(links[0]!.replaceAll('&amp;', '&')).searchParams;
    expect(params.get('display')).toBe('swap');
    expect(params.getAll('family').map(value => value.split(':')[0])).toEqual(['Inter', 'Noto Sans KR', 'Outfit']);
    expect(readFileSync('index.css', 'utf8')).toMatch(/--font-sans:\s*'Inter',\s*'Noto Sans KR'/);
});
