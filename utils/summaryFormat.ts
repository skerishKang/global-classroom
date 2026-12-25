/**
 * #151: small, dependency-free formatter for AI conversation summaries.
 *
 * The server returns light markdown (## headings, -/* bullets, numbered lists,
 * **bold**). We turn it into structured blocks rendered with ordinary React
 * elements (never dangerouslySetInnerHTML), so any HTML inside the model output
 * stays literal text. The same blocks produce the readable copy/download text
 * without markdown markers.
 */
export type SummaryInline = {
    text: string;
    bold: boolean;
};

export type SummaryBlock =
    | { type: 'heading'; level: number; content: SummaryInline[] }
    | { type: 'paragraph'; content: SummaryInline[] }
    | { type: 'unordered-list'; items: SummaryInline[][] }
    | { type: 'ordered-list'; start: number; items: SummaryInline[][] };

const EMPHASIS_PATTERN = /\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|\*([^*\n]+?)\*/g;
const HORIZONTAL_RULE_PATTERN = /^(?:-{3,}|\*{3,}|_{3,})$/;

function pushPlain(parts: SummaryInline[], raw: string) {
    if (!raw) return;
    // Unbalanced markdown bold markers must not leak into the readable text.
    const text = raw.replace(/\*\*/g, '');
    if (text) parts.push({ text, bold: false });
}

/** Splits one line into plain and bold runs. Delimiters are never kept. */
export function parseSummaryInline(line: string): SummaryInline[] {
    const parts: SummaryInline[] = [];
    const source = String(line ?? '');
    let lastIndex = 0;
    EMPHASIS_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = EMPHASIS_PATTERN.exec(source)) !== null) {
        if (match.index > lastIndex) pushPlain(parts, source.slice(lastIndex, match.index));
        const isBold = match[1] !== undefined || match[2] !== undefined;
        const inner = (match[1] ?? match[2] ?? match[3] ?? '').replace(/\*\*/g, '');
        if (inner) parts.push({ text: inner, bold: isBold });
        lastIndex = match.index + match[0].length;
    }
    if (lastIndex < source.length) pushPlain(parts, source.slice(lastIndex));
    return parts;
}

/** Converts the model's light markdown into headings, lists, and paragraphs. */
export function parseSummary(markdown: string): SummaryBlock[] {
    if (typeof markdown !== 'string' || !markdown.trim()) return [];
    const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
    const blocks: SummaryBlock[] = [];
    let paragraphLines: string[] = [];
    let list: { type: 'unordered-list' | 'ordered-list'; start: number; items: string[] } | null = null;

    const flushParagraph = () => {
        if (paragraphLines.length === 0) return;
        const content = parseSummaryInline(paragraphLines.join(' '));
        paragraphLines = [];
        if (content.some((part) => part.text.trim())) blocks.push({ type: 'paragraph', content });
    };
    const flushList = () => {
        if (!list) return;
        const items = list.items
            .map((item) => parseSummaryInline(item))
            .filter((parts) => parts.some((part) => part.text.trim()));
        if (items.length > 0) {
            if (list.type === 'ordered-list') blocks.push({ type: 'ordered-list', start: list.start, items });
            else blocks.push({ type: 'unordered-list', items });
        }
        list = null;
    };

    for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) {
            flushParagraph();
            flushList();
            continue;
        }
        if (HORIZONTAL_RULE_PATTERN.test(trimmed.replace(/\s+/g, ''))) {
            flushParagraph();
            flushList();
            continue;
        }
        const heading = trimmed.match(/^(#{1,6})\s+(.*?)\s*#*$/);
        if (heading) {
            flushParagraph();
            flushList();
            const content = parseSummaryInline(heading[2].trim());
            if (content.some((part) => part.text.trim())) {
                blocks.push({ type: 'heading', level: heading[1].length, content });
            }
            continue;
        }
        const bullet = rawLine.match(/^\s{0,4}[-*+•]\s+(.*)$/);
        if (bullet) {
            flushParagraph();
            if (!list || list.type !== 'unordered-list') {
                flushList();
                list = { type: 'unordered-list', start: 1, items: [] };
            }
            list.items.push(bullet[1]);
            continue;
        }
        const ordered = rawLine.match(/^\s{0,4}(\d+)[.)]\s+(.*)$/);
        if (ordered) {
            flushParagraph();
            if (!list || list.type !== 'ordered-list') {
                flushList();
                list = { type: 'ordered-list', start: Number(ordered[1]) || 1, items: [] };
            }
            list.items.push(ordered[2]);
            continue;
        }
        flushList();
        paragraphLines.push(trimmed);
    }
    flushParagraph();
    flushList();
    return blocks;
}

const inlineText = (parts: SummaryInline[]): string => parts.map((part) => part.text).join('');

/** Readable plain text for clipboard / .txt download: no #, *, -, ** markers. */
export function summaryPlainText(blocks: SummaryBlock[]): string {
    const lines: string[] = [];
    blocks.forEach((block, index) => {
        if (block.type === 'heading' || block.type === 'paragraph') {
            lines.push(inlineText(block.content));
        } else if (block.type === 'unordered-list') {
            for (const item of block.items) lines.push(`• ${inlineText(item)}`);
        } else {
            block.items.forEach((item, itemIndex) => lines.push(`${block.start + itemIndex}. ${inlineText(item)}`));
        }
        if (index < blocks.length - 1) lines.push('');
    });
    return lines.join('\n').trim();
}

/** Stable identity of everything a summary depends on (conversation, session, UI language). */
export function summaryConversationKey(
    sessionId: string,
    lang: string,
    items: ReadonlyArray<{ original: string; translated?: string }>,
): string {
    return `${sessionId}\u0001${lang}\u0001${items
        .map((item) => `${item.original ?? ''}\u0002${item.translated ?? ''}`)
        .join('\u0003')}`;
}

export type SummaryApiFailure = {
    status: number | null;
    serverMessage: string;
};

/** Reads the HTTP status and server-provided guidance out of postApi's Error text. */
export function parseSummaryApiError(error: unknown): SummaryApiFailure {
    const message = error instanceof Error ? error.message : String(error ?? '');
    const match = /^API Error (\d{3})\b([\s\S]*)$/.exec(message);
    if (!match) return { status: null, serverMessage: '' };
    const rest = match[2] || '';
    const colon = rest.indexOf(':');
    return {
        status: Number(match[1]),
        serverMessage: colon >= 0 ? rest.slice(colon + 1).trim() : '',
    };
}
