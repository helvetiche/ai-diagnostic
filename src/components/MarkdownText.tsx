import { CheckIcon, CopyIcon } from "@phosphor-icons/react";
import { Fragment, useMemo, useState, type ReactNode } from "react";

import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

const INLINE = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`)/g;

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/\\\|/g, "|").trim());
}

function isTableDivider(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function tableAlignment(line: string): string[] {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) {
      return "text-center";
    }
    if (right) {
      return "text-right";
    }
    return "text-left";
  });
}

function isSpecial(line: string): boolean {
  const value = line.trim();
  return (
    value.startsWith("```") ||
    /^#{1,6}\s/.test(value) ||
    /^[-*]\s/.test(value) ||
    /^\d+\.\s/.test(value) ||
    /^>\s?/.test(value) ||
    /^(-{3,}|\*{3,}|_{3,})$/.test(value) ||
    (value.includes("|") && isTableDivider(value))
  );
}

type Reveal = {
  index: number;
  stagger: number;
  maxDelay: number;
};

const TYPEWRITER_STAGGER_MS = 6;
const TYPEWRITER_MAX_DELAY_MS = 650;

function createReveal(start: number): Reveal {
  return {
    index: start,
    stagger: TYPEWRITER_STAGGER_MS,
    maxDelay: TYPEWRITER_MAX_DELAY_MS,
  };
}

function plain(text: string, key: string, reveal?: Reveal): ReactNode {
  if (!reveal) {
    return <span key={key}>{text}</span>;
  }

  return (
    <span key={key}>
      {text.split(/(\s+)/).filter(Boolean).map((part, index) => {
        if (/^\s+$/.test(part)) {
          return <span key={`${key}-space-${index}`}>{part}</span>;
        }

        const delay = Math.min(reveal.index * reveal.stagger, reveal.maxDelay);
        reveal.index += 1;
        return (
          <span
            key={`${key}-word-${index}`}
            className="typewriter-char"
            style={{ animationDelay: `${delay}ms` }}
          >
            {part}
          </span>
        );
      })}
    </span>
  );
}

function inline(text: string, keyPrefix: string, reveal?: Reveal): ReactNode[] {
  const nodes: ReactNode[] = [];
  INLINE.lastIndex = 0;
  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = INLINE.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(plain(text.slice(last, match.index), `${keyPrefix}-plain-${last}`, reveal));
    }

    const token = match[0];
    const key = `${keyPrefix}-token-${match.index}`;
    if (token.startsWith("**")) {
      nodes.push(
        <strong key={key} className="font-medium">
          {plain(token.slice(2, -2), key, reveal)}
        </strong>,
      );
    } else if (token.startsWith("`")) {
      nodes.push(
        <code key={key} className="bg-surface-muted px-1 font-mono text-[11px] text-primary">
          {plain(token.slice(1, -1), key, reveal)}
        </code>,
      );
    } else {
      nodes.push(<em key={key}>{plain(token.slice(1, -1), key, reveal)}</em>);
    }

    last = match.index + token.length;
  }

  if (last < text.length) {
    nodes.push(plain(text.slice(last), `${keyPrefix}-plain-${last}`, reveal));
  }

  return nodes;
}

type CodeTokenKind = "plain" | "comment" | "string" | "number" | "keyword" | "function";

type CodeToken = { text: string; kind: CodeTokenKind };

const CODE_TOKEN_CLASS: Record<CodeTokenKind, string> = {
  plain: "text-foreground",
  comment: "text-muted-foreground",
  string: "text-success",
  number: "text-warning",
  keyword: "text-primary",
  function: "text-info",
};

const CODE_KEYWORDS: Record<string, Set<string>> = {
  js: new Set(
    "const let var function return if else for while of in new class extends import export from default async await try catch finally throw typeof instanceof this null undefined true false interface type enum public private protected readonly static void as implements".split(
      " ",
    ),
  ),
  json: new Set("true false null".split(" ")),
  shell: new Set(
    "if then else fi for while do done case esac function in export local return sudo cd echo set unset source alias".split(
      " ",
    ),
  ),
  powershell: new Set(
    "if else elseif foreach for while do switch function param return throw try catch finally begin process end in filter class using".split(
      " ",
    ),
  ),
  python: new Set(
    "def class return if elif else for while in is not and or import from as try except finally raise with lambda pass break continue global nonlocal yield True False None async await".split(
      " ",
    ),
  ),
  sql: new Set(
    "select from where insert into values update set delete create table alter drop join left right inner outer on group by order having limit as and or not null is in like case when then end union distinct".split(
      " ",
    ),
  ),
  rust: new Set(
    "fn let mut const static struct enum impl trait for while loop if else match return use mod pub crate self super as in where move ref unsafe async await dyn true false".split(
      " ",
    ),
  ),
  html: new Set<string>(),
  css: new Set<string>(),
  config: new Set("true false yes no null on off".split(" ")),
  default: new Set("true false null undefined".split(" ")),
};

const CODE_COMMENTS: Record<string, string[]> = {
  js: ["//"],
  json: [],
  shell: ["#"],
  powershell: ["#"],
  python: ["#"],
  sql: ["--"],
  rust: ["//"],
  html: [],
  css: [],
  config: ["#"],
  default: ["//", "#"],
};

function codeFamily(lang: string): string {
  const id = lang.trim().toLowerCase();
  if (/^(js|javascript|mjs|cjs|jsx|ts|typescript|tsx)$/.test(id)) {
    return "js";
  }
  if (/^(json|jsonc)$/.test(id)) {
    return "json";
  }
  if (/^(sh|bash|shell|zsh|console|shellsession)$/.test(id)) {
    return "shell";
  }
  if (/^(pwsh|powershell|ps1)$/.test(id)) {
    return "powershell";
  }
  if (/^(py|python)$/.test(id)) {
    return "python";
  }
  if (id === "sql") {
    return "sql";
  }
  if (/^(rs|rust)$/.test(id)) {
    return "rust";
  }
  if (/^(html|htm|xml|svg|vue)$/.test(id)) {
    return "html";
  }
  if (/^(css|scss|sass|less)$/.test(id)) {
    return "css";
  }
  if (/^(yml|yaml|toml|ini|conf|cfg|properties|env)$/.test(id)) {
    return "config";
  }
  return "default";
}

function isWordChar(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char);
}

function readCodeTokens(line: string, family: string): CodeToken[] {
  const keywords = CODE_KEYWORDS[family] ?? CODE_KEYWORDS.default;
  const comments = CODE_COMMENTS[family] ?? CODE_COMMENTS.default;
  const tokens: CodeToken[] = [];
  let plain = "";
  let index = 0;

  function flushPlain() {
    if (plain.length > 0) {
      tokens.push({ text: plain, kind: "plain" });
      plain = "";
    }
  }

  while (index < line.length) {
    const rest = line.slice(index);

    if (comments.some((marker) => rest.startsWith(marker))) {
      flushPlain();
      tokens.push({ text: rest, kind: "comment" });
      break;
    }

    const char = line[index];

    if (char === '"' || char === "'" || char === "`") {
      flushPlain();
      let cursor = index + 1;
      while (cursor < line.length) {
        if (line[cursor] === "\\" && cursor + 1 < line.length) {
          cursor += 2;
          continue;
        }
        if (line[cursor] === char) {
          cursor += 1;
          break;
        }
        cursor += 1;
      }
      tokens.push({ text: line.slice(index, cursor), kind: "string" });
      index = cursor;
      continue;
    }

    if (/[0-9]/.test(char)) {
      flushPlain();
      let cursor = index + 1;
      while (cursor < line.length && /[0-9a-fA-FxX._]/.test(line[cursor])) {
        cursor += 1;
      }
      tokens.push({ text: line.slice(index, cursor), kind: "number" });
      index = cursor;
      continue;
    }

    if (/[A-Za-z_$]/.test(char)) {
      flushPlain();
      let cursor = index + 1;
      while (cursor < line.length && isWordChar(line[cursor])) {
        cursor += 1;
      }
      const word = line.slice(index, cursor);
      const followedByCall = line.slice(cursor).trimStart().startsWith("(");
      const kind: CodeTokenKind = keywords.has(word)
        ? "keyword"
        : followedByCall
          ? "function"
          : "plain";
      tokens.push({ text: word, kind });
      index = cursor;
      continue;
    }

    plain += char;
    index += 1;
  }

  flushPlain();
  return tokens;
}

function HighlightedCode({ code, lang }: { code: string; lang: string }) {
  const family = codeFamily(lang);
  const lines = code.split("\n");

  return (
    <>
      {lines.map((line, lineIndex) => (
        <Fragment key={lineIndex}>
          {readCodeTokens(line, family).map((token, tokenIndex) => (
            <span key={tokenIndex} className={CODE_TOKEN_CLASS[token.kind]}>
              {token.text}
            </span>
          ))}
          {lineIndex < lines.length - 1 ? "\n" : null}
        </Fragment>
      ))}
    </>
  );
}

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await copyText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="relative my-1">
      <button
        type="button"
        onClick={() => void handleCopy()}
        aria-label={copied ? "Copied code" : "Copy code"}
        title={copied ? "Copied" : "Copy code"}
        className="absolute top-1.5 right-1.5 z-10 border border-border-subtle bg-surface p-1 text-muted-foreground transition-colors duration-[120ms] ease-soft hover:text-foreground"
      >
        {copied ? (
          <CheckIcon size={11} className="text-success" aria-hidden="true" />
        ) : (
          <CopyIcon size={11} aria-hidden="true" />
        )}
      </button>
      <pre className="overflow-x-auto border border-border-subtle bg-surface-muted py-2 pr-9 pl-2 font-mono text-[11px] leading-4 text-foreground">
        <code>
          <HighlightedCode code={code} lang={lang} />
        </code>
      </pre>
    </div>
  );
}

type BlockContent =
  | { type: "code"; code: string; lang: string }
  | { type: "table"; headers: string[]; alignments: string[]; rows: string[][] }
  | { type: "rule" }
  | { type: "heading"; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "quote"; items: string[] }
  | { type: "paragraph"; lines: string[] };

type MarkdownBlock = BlockContent & { key: string };
type ParsedBlock = { content: BlockContent | null; next: number };

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function blockWordCount(block: MarkdownBlock): number {
  switch (block.type) {
    case "paragraph":
      return block.lines.reduce((total, line) => total + wordCount(line), 0);
    case "list":
    case "quote":
      return block.items.reduce((total, item) => total + wordCount(item), 0);
    case "heading":
      return wordCount(block.text);
    case "table":
      return [...block.headers, ...block.rows.flat()].reduce(
        (total, cell) => total + wordCount(cell),
        0,
      );
    case "code":
    case "rule":
      return 0;
  }
}

function readCodeBlock(lines: string[], index: number): ParsedBlock {
  const opener = (lines[index] ?? "").trim();
  const lang = opener.slice(3).trim().split(/\s+/)[0] ?? "";
  const code: string[] = [];
  let cursor = index + 1;
  while (cursor < lines.length && !lines[cursor].trim().startsWith("```")) {
    code.push(lines[cursor]);
    cursor += 1;
  }
  if (cursor < lines.length) {
    cursor += 1;
  }
  return { content: { type: "code", code: code.join("\n"), lang }, next: cursor };
}

function readTable(lines: string[], index: number): ParsedBlock {
  const headers = splitTableRow(lines[index] ?? "");
  const alignments = tableAlignment(lines[index + 1] ?? "");
  const rows: string[][] = [];
  let cursor = index + 2;
  while (cursor < lines.length && (lines[cursor] ?? "").trim().startsWith("|")) {
    rows.push(splitTableRow(lines[cursor] ?? ""));
    cursor += 1;
  }
  return { content: { type: "table", headers, alignments, rows }, next: cursor };
}

function readList(lines: string[], index: number, ordered: boolean): ParsedBlock {
  const pattern = ordered ? /^\d+\.\s+/ : /^[-*]\s+/;
  const items: string[] = [];
  let cursor = index;
  while (cursor < lines.length && pattern.test(lines[cursor] ?? "")) {
    items.push((lines[cursor] ?? "").replace(pattern, ""));
    cursor += 1;
  }
  return { content: { type: "list", ordered, items }, next: cursor };
}

function readQuote(lines: string[], index: number): ParsedBlock {
  const items: string[] = [];
  let cursor = index;
  while (cursor < lines.length && /^>\s?/.test(lines[cursor] ?? "")) {
    items.push((lines[cursor] ?? "").replace(/^>\s?/, ""));
    cursor += 1;
  }
  return { content: { type: "quote", items }, next: cursor };
}

function readParagraph(lines: string[], index: number): ParsedBlock {
  const collected: string[] = [];
  let cursor = index;
  while (
    cursor < lines.length &&
    (lines[cursor] ?? "").trim() !== "" &&
    !isSpecial(lines[cursor] ?? "")
  ) {
    collected.push(lines[cursor] ?? "");
    cursor += 1;
  }

  if (collected.length === 0) {
    // An indented special line (for example a nested bullet) is not matched by
    // the block anchors below, which all expect column zero. Render it as a
    // paragraph and always advance, or the parser spins on the same line.
    return { content: { type: "paragraph", lines: [lines[index] ?? ""] }, next: index + 1 };
  }

  return { content: { type: "paragraph", lines: collected }, next: cursor };
}

function readBlock(lines: string[], index: number): ParsedBlock {
  const line = lines[index] ?? "";

  if (line.trim().startsWith("```")) {
    return readCodeBlock(lines, index);
  }
  if (line.includes("|") && isTableDivider(lines[index + 1] ?? "")) {
    return readTable(lines, index);
  }
  if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
    return { content: { type: "rule" }, next: index + 1 };
  }
  if (isTableDivider(line)) {
    return { content: null, next: index + 1 };
  }
  const heading = /^(#{1,6})\s+(.*)$/.exec(line);
  if (heading) {
    return { content: { type: "heading", text: heading[2] ?? "" }, next: index + 1 };
  }
  if (/^[-*]\s+/.test(line)) {
    return readList(lines, index, false);
  }
  if (/^\d+\.\s+/.test(line)) {
    return readList(lines, index, true);
  }
  if (/^>\s?/.test(line)) {
    return readQuote(lines, index);
  }
  return readParagraph(lines, index);
}

function parseMarkdown(lines: string[]): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    if ((lines[index] ?? "").trim() === "") {
      index += 1;
      continue;
    }
    const parsed = readBlock(lines, index);
    if (parsed.content) {
      blocks.push({ ...parsed.content, key: `md-${blocks.length}` });
    }
    index = parsed.next > index ? parsed.next : index + 1;
  }
  return blocks;
}

function MarkdownTable({
  headers,
  alignments,
  rows,
  revealStart,
}: {
  headers: string[];
  alignments: string[];
  rows: string[][];
  revealStart: number;
}) {
  const reveal = createReveal(revealStart);

  return (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse font-sans text-[11px]">
        <thead>
          <tr>
            {headers.map((cell, cellIndex) => (
              <th
                key={cellIndex}
                className={cn(
                  "border border-border-subtle bg-surface-muted px-2 py-1 font-medium text-foreground",
                  alignments[cellIndex] ?? "text-left",
                )}
              >
                {inline(cell, `table-head-${cellIndex}`, reveal)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {headers.map((_, cellIndex) => (
                <td
                  key={cellIndex}
                  className={cn(
                    "border border-border-subtle px-2 py-1 align-top text-foreground",
                    alignments[cellIndex] ?? "text-left",
                  )}
                >
                  {inline(row[cellIndex] ?? "", `table-${rowIndex}-${cellIndex}`, reveal)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MarkdownList({
  items,
  ordered,
  revealStart,
}: {
  items: string[];
  ordered: boolean;
  revealStart: number;
}) {
  const reveal = createReveal(revealStart);
  const entries = items.map((item, itemIndex) => (
    <li key={itemIndex}>
      {inline(item, `${ordered ? "ordered" : "unordered"}-${itemIndex}`, reveal)}
    </li>
  ));
  return ordered ? (
    <ol className="my-1 list-decimal space-y-0.5 pl-4">{entries}</ol>
  ) : (
    <ul className="my-1 list-disc space-y-0.5 pl-4">{entries}</ul>
  );
}

function MarkdownQuote({ items, revealStart }: { items: string[]; revealStart: number }) {
  const reveal = createReveal(revealStart);
  return (
    <blockquote className="my-1 pl-2 italic text-muted-foreground">
      {items.map((quote, quoteIndex) => (
        <span key={quoteIndex} className="block">
          {inline(quote, `quote-${quoteIndex}`, reveal)}
        </span>
      ))}
    </blockquote>
  );
}

function MarkdownParagraph({ lines, revealStart }: { lines: string[]; revealStart: number }) {
  const reveal = createReveal(revealStart);
  return (
    <p className="my-1 first:mt-0 last:mb-0">
      {lines.map((item, paragraphIndex) => (
        <span key={paragraphIndex} className="block">
          {inline(item, `paragraph-${paragraphIndex}`, reveal)}
        </span>
      ))}
    </p>
  );
}

function MarkdownBlockView({
  block,
  revealStart,
}: {
  block: MarkdownBlock;
  revealStart: number;
}) {
  const headingReveal = createReveal(revealStart);

  switch (block.type) {
    case "code": {
      return <CodeBlock code={block.code} lang={block.lang} />;
    }
    case "table": {
      return <MarkdownTable {...block} revealStart={revealStart} />;
    }
    case "rule": {
      return <hr className="my-3 border-t border-border-subtle" />;
    }
    case "heading": {
      return (
        <p className="mt-1 mb-0.5 font-medium text-foreground">
          {inline(block.text, "heading", headingReveal)}
        </p>
      );
    }
    case "list": {
      return <MarkdownList items={block.items} ordered={block.ordered} revealStart={revealStart} />;
    }
    case "quote": {
      return <MarkdownQuote items={block.items} revealStart={revealStart} />;
    }
    case "paragraph": {
      return <MarkdownParagraph lines={block.lines} revealStart={revealStart} />;
    }
  }
}

export function MarkdownText({ text }: { text: string }) {
  const blocks = useMemo(() => {
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    return parseMarkdown(lines);
  }, [text]);

  let revealStart = 0;
  const rendered = blocks.map((block) => {
    const blockStart = revealStart;
    revealStart += blockWordCount(block);
    return <MarkdownBlockView key={block.key} block={block} revealStart={blockStart} />;
  });

  return <div className="block">{rendered}</div>;
}
