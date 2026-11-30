import React, {useCallback, useEffect, useRef, useState} from 'react';
import clsx from 'clsx';
import {Check, Copy, ExternalLink, LoaderCircle} from 'lucide-react';

import styles from './styles.module.css';

type CopyStatus = 'idle' | 'loading' | 'copied' | 'error';

const markdownCache = new Map<string, string>();

function normalizePermalink(permalink: string): string {
  const clean = permalink.trim();
  return clean.length > 1 && clean.endsWith('/') ? clean.slice(0, -1) : clean;
}

async function writeClipboard(text: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!ok) {
    throw new Error('Clipboard copy failed');
  }
}

function stripFrontMatter(markdown: string): string {
  const normalized = markdown.replace(/^\uFEFF/, '');
  if (!normalized.startsWith('---')) {
    return normalized.trimStart();
  }
  const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(normalized);
  if (!match) {
    return normalized.trimStart();
  }
  return normalized.slice(match[0].length).replace(/^\r?\n+/, '');
}

async function fetchMarkdownSource(mdPath: string): Promise<string> {
  const cached = markdownCache.get(mdPath);
  if (cached !== undefined) {
    return cached;
  }

  const response = await fetch(mdPath, {
    headers: {Accept: 'text/markdown, text/plain;q=0.9'},
  });
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const text = await response.text();
  const looksLikeHtml =
    contentType.includes('text/html') ||
    /^\s*<!doctype\s+html/i.test(text) ||
    /^\s*<html\b/i.test(text);

  if (response.ok && !looksLikeHtml && text.trim().length > 0) {
    const clean = stripFrontMatter(text);
    markdownCache.set(mdPath, clean);
    return clean;
  }

  throw new Error(`Markdown endpoint unavailable: ${mdPath}`);
}

export default function CopyMarkdownButton({
  permalink,
  title,
  variant = 'standalone',
  className,
}: {
  permalink: string;
  title?: string;
  /**
   * - `standalone`: bordered pill with text label (e.g. blog header)
   * - `inline-icon`: compact icon-only actions embedded inside the corner chip
   */
  variant?: 'standalone' | 'inline-icon';
  className?: string;
}): JSX.Element {
  const [status, setStatus] = useState<CopyStatus>('idle');
  const timerRef = useRef<number | null>(null);
  const mdPath = `${normalizePermalink(permalink)}.md`;

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const scheduleReset = useCallback((delayMs: number) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setStatus('idle');
      timerRef.current = null;
    }, delayMs);
  }, []);

  const handleCopy = useCallback(async () => {
    if (status === 'loading') {
      return;
    }
    setStatus('loading');
    try {
      const markdown = await fetchMarkdownSource(mdPath);
      await writeClipboard(markdown);
      setStatus('copied');
      scheduleReset(2200);
    } catch {
      setStatus('error');
      scheduleReset(2500);
    }
  }, [mdPath, scheduleReset, status]);

  const copyTooltip =
    status === 'loading'
      ? '正在读取 Markdown…'
      : status === 'copied'
        ? '已复制 Markdown'
        : status === 'error'
          ? '复制失败，请重试'
          : '复制 Markdown';

  const statusIcon =
    status === 'loading' ? (
      <LoaderCircle
        className={clsx(styles.icon, styles.spin)}
        size={13.5}
        strokeWidth={1.85}
        aria-hidden="true"
      />
    ) : status === 'copied' ? (
      <Check
        className={clsx(styles.icon, styles.iconCopied)}
        size={13.5}
        strokeWidth={2.2}
        aria-hidden="true"
      />
    ) : (
      <Copy
        className={styles.icon}
        size={13.5}
        strokeWidth={1.85}
        aria-hidden="true"
      />
    );

  if (variant === 'inline-icon') {
    return (
      <span
        className={clsx(styles.inlineGroup, className)}
        data-copy-markdown-widget="true">
        <button
          type="button"
          className={clsx(
            styles.inlineIconBtn,
            status === 'copied' && styles.inlineIconBtnCopied,
            status === 'error' && styles.inlineIconBtnError,
          )}
          onClick={handleCopy}
          disabled={status === 'loading'}
          data-tooltip={copyTooltip}
          data-tooltip-force={status === 'copied' || status === 'error' ? 'true' : undefined}
          aria-label={copyTooltip}>
          {statusIcon}
        </button>
        <span className={styles.divider} aria-hidden="true" />
        <a
          href={mdPath}
          target="_blank"
          rel="noopener noreferrer"
          className={styles.inlineRawLink}
          data-tooltip="查看原始 Markdown"
          aria-label="查看原始 Markdown">
          <ExternalLink size={12.5} strokeWidth={1.9} aria-hidden="true" />
        </a>
      </span>
    );
  }

  const label =
    status === 'loading'
      ? '读取中…'
      : status === 'copied'
        ? '已复制 MD'
        : status === 'error'
          ? '复制失败'
          : '复制 Markdown';

  return (
    <div
      className={clsx(styles.pill, status === 'copied' && styles.pillCopied, className)}
      data-copy-markdown-widget="true">
      <button
        type="button"
        className={styles.copyBtn}
        onClick={handleCopy}
        disabled={status === 'loading'}
        title={copyTooltip}
        aria-label="复制本文纯净 Markdown">
        {statusIcon}
        <span className={styles.label}>{label}</span>
      </button>
      <span className={styles.divider} aria-hidden="true" />
      <a
        href={mdPath}
        target="_blank"
        rel="noopener noreferrer"
        className={styles.rawLink}
        data-tooltip="查看原始 Markdown"
        aria-label="查看原始 Markdown">
        <ExternalLink size={12.5} strokeWidth={1.9} aria-hidden="true" />
      </a>
    </div>
  );
}
