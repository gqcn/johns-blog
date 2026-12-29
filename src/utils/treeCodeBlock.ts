import type * as PrismNamespace from 'prismjs';

const PLAIN_LANGUAGES = new Set(['', 'text', 'plaintext', 'txt', 'plain']);

// Matches lines that contain a Unicode tree branch followed by an entry label
// (e.g. `├── AGENTS.md`, `│   └── temp/`), while excluding ASCII box diagrams
// drawn with corner/junction characters (`┌`, `┐`, `┤`, `┘`).
const TREE_BRANCH_RE = /^[ \t│├└─]*[├└]─+\s+\S/m;
const BOX_DIAGRAM_RE = /[┌┐┤┘]/;

export function isTreeCodeBlock(code: string): boolean {
  return TREE_BRANCH_RE.test(code) && !BOX_DIAGRAM_RE.test(code);
}

export function extractExplicitLanguage(
  language?: string,
  className?: string,
): string {
  if (language) {
    return language.trim().toLowerCase();
  }
  const match = className?.match(/\blanguage-([^\s]+)/i);
  return match ? match[1].toLowerCase() : '';
}

export function shouldAutoHighlightAsTree(
  explicitLanguage: string,
  code: string,
): boolean {
  return PLAIN_LANGUAGES.has(explicitLanguage) && isTreeCodeBlock(code);
}

export function replaceLanguageClassName(
  className: string | undefined,
  nextLanguage: string,
): string {
  if (!className) {
    return `language-${nextLanguage}`;
  }
  if (/\blanguage-[^\s]+/i.test(className)) {
    return className.replace(/\blanguage-[^\s]+/i, `language-${nextLanguage}`);
  }
  return `${className} language-${nextLanguage}`;
}

export const TREE_PRISM_GRAMMAR: PrismNamespace.Grammar = {
  comment: {
    pattern: /(^|[ \t])#.*/,
    lookbehind: true,
  },
};
