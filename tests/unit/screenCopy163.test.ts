import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import ts from 'typescript';

const copyProps = /^(?:title|alt|aria-label|aria-description|aria-valuetext|placeholder|label|caption|subtitle|message|hint|description|children|text|helperText|closeLabel|loginLabel|loginRequired)$/;
const notifications = /^(?:enqueueToast|setErrorMessage|setDriveRestoreMessage|setAccountStatusError|onError|alert|confirm)$/;

// Administrative account indicators are deliberately Korean. The three speaker
// constants are part of the existing file format, not the displayed labels.
const adminText = new Set([
    'JSON', '받아쓰기 계정 선택', '받아쓰기 계정', '키가 등록되지 않았습니다', '작업 중에는 계정을 바꿀 수 없습니다.', '계정 선택',
    '계정', '· 미연결', '· 사용 중', '확인 중…', '연결 상태 확인', '계정 2는 키를 등록한 후 사용할 수 있습니다.',
    '키 등록 확인됨 · 실제 사용 가능 여부는 요청 시 확인', '오늘 파일 받아쓰기 시도 · 이 브라우저 기록', '회',
    '회 참고 잔여 · 실제 한도가 아닌 이 브라우저 기록', '계정 설정을 확인할 수 없어 계정 2를 사용할 수 없습니다.',
]);

function literals(path: string, code: string) {
    const root = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const found: string[] = [];
    const declarations = new Map<string, ts.Expression>();
    const visited = new Set<ts.Node>();
    function collect(node: ts.Node) {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) declarations.set(node.name.text, node.initializer);
        ts.forEachChild(node, collect);
    }
    collect(root);
    function check(node: ts.Node, text: string) {
        const value = text.trim();
        if (!/[a-z가-힣]/i.test(value)) return;
        if (path === 'components/TranscribePage.tsx' && adminText.has(value)) return;
        if (value === 'PADIEM' && path === 'components/AppHeader.tsx') return;
        const { line } = root.getLineAndCharacterOfPosition(node.getStart(root));
        found.push(`${path}:${line + 1} ${value}`);
    }
    function displayed(node: ts.Node | undefined) {
        if (!node || visited.has(node)) return;
        visited.add(node);
        if (ts.isStringLiteralLike(node) || ts.isJsxText(node)) check(node, node.text);
        else if (ts.isIdentifier(node)) displayed(declarations.get(node.text));
        else if (ts.isConditionalExpression(node)) {
            displayed(node.whenTrue);
            displayed(node.whenFalse);
        } else if (ts.isBinaryExpression(node)) {
            if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) displayed(node.left);
            displayed(node.right);
        } else if (ts.isTemplateExpression(node)) {
            check(node.head, node.head.text);
            for (const span of node.templateSpans) {
                displayed(span.expression);
                check(span.literal, span.literal.text);
            }
        } else if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) displayed(node.expression);
    }
    function visit(node: ts.Node) {
        if (ts.isJsxText(node) || (ts.isJsxExpression(node) && !ts.isJsxAttribute(node.parent))) displayed(node);
        if (ts.isJsxAttribute(node) && copyProps.test(node.name.getText())) displayed(node.initializer);
        if (ts.isPropertyAssignment(node) && copyProps.test(node.name.getText())) displayed(node.initializer);
        if (ts.isCallExpression(node) && notifications.test(node.expression.getText().split('.').pop()!)) displayed(node.arguments[0]);
        ts.forEachChild(node, visit);
    }
    visit(root);
    return found;
}

describe('화면에 고정 문구를 추가하지 않는다', () => {
    test('한글·영어, 변수, 조건부 문구와 알림도 잡아낸다', () => {
        const sample = `const note = 'Hello'; const title = ok ? 'Start' : '닫기';
          const view = <button title={title} aria-label="보내기">Save{note}{busy && '잠시만 기다리세요'}</button>;
          enqueueToast(\`Failed: \${reason}\`);`;
        expect(literals('sample.tsx', sample).map(line => line.split(' ').slice(1).join(' ')))
            .toEqual(['Start', '닫기', '보내기', 'Save', 'Hello', '잠시만 기다리세요', 'Failed:']);
    });
    test('사용자 화면과 알림은 번역 표를 쓴다', () => {
        const files = ['App.tsx', 'index.tsx', 'utils/exportResult.ts', ...['components', 'hooks'].flatMap(folder =>
            readdirSync(folder, { recursive: true, encoding: 'utf8' })
                .filter(file => /\.tsx?$/.test(file) && file !== 'AdminPanelModal.tsx')
                .map(file => `${folder}/${file}`))];
        expect(files).toContain('components/TranscribePage.tsx');
        expect(files.flatMap(path => literals(path, readFileSync(path, 'utf8')))).toEqual([]);
    });
});
