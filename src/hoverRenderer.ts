import * as vscode from 'vscode';
import { LANGUAGE_LABELS, PROVIDER_LABELS, TranslationResult } from './types';

export interface ReplaceCommandArgs {
  text: string;
  uri: string;
  startLine: number;
  startChar: number;
  endLine: number;
  endChar: number;
}

export interface CopyCommandArgs {
  text: string;
}

function encodeCommandUri(command: string, args?: unknown): string {
  if (args === undefined) {
    return `command:${command}`;
  }
  const encoded = encodeURIComponent(JSON.stringify([args]));
  return `command:${command}?${encoded}`;
}

function escapeMarkdown(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/([*_`~[\]])/g, '\\$1');
}

const TRUSTED_COMMANDS = [
  'vsTranslate.translateSelection',
  'vsTranslate.copyTranslation',
  'vsTranslate.replaceSelection',
  'vsTranslate.selectTargetLanguage',
  'vsTranslate.selectProvider',
  'vsTranslate.openMenu',
];

/**
 * Hiển thị thẻ kết quả dịch thuật & từ điển đầy đủ theo phong cách Ddict.
 */
export function buildTranslationCardMarkdown(
  result: TranslationResult,
  documentUri: vscode.Uri,
  range: vscode.Range
): vscode.MarkdownString {
  const lines: string[] = [];

  const sourceCode = (result.detectedSourceLang || 'auto').toUpperCase();
  const targetLabel = LANGUAGE_LABELS[result.targetLang] ?? result.targetLang.toUpperCase();
  const providerShort =
    result.provider === 'google'
      ? 'Google'
      : result.provider === 'openai'
        ? 'OpenAI'
        : result.provider === 'gemini'
          ? 'Gemini'
          : 'DeepL';

  const copyUri = encodeCommandUri('vsTranslate.copyTranslation', {
    text: result.translatedText,
  } satisfies CopyCommandArgs);

  const replaceBase: Omit<ReplaceCommandArgs, 'text'> = {
    uri: documentUri.toString(),
    startLine: range.start.line,
    startChar: range.start.character,
    endLine: range.end.line,
    endChar: range.end.character,
  };

  const replaceUri = encodeCommandUri('vsTranslate.replaceSelection', {
    ...replaceBase,
    text: result.translatedText,
  } satisfies ReplaceCommandArgs);

  const settingsMenuUri = encodeCommandUri('vsTranslate.openMenu');

  // Thanh tiêu đề + nút chức năng nhanh
  lines.push(
    `$(globe) **VS Translate** \`${sourceCode} → ${targetLabel}\` · *${providerShort}* &nbsp;&nbsp; ` +
      `[$(copy) Copy](${copyUri} "Copy bản dịch vào Clipboard") &nbsp;|&nbsp; ` +
      `[$(replace) Thay thế](${replaceUri} "Thay thế đoạn đang bôi đen bằng bản dịch") &nbsp;|&nbsp; ` +
      `[$(gear)](${settingsMenuUri} "Cấu hình nhanh chế độ dịch & ngôn ngữ")`
  );
  lines.push('');
  lines.push('---');

  // Phiên âm (nếu có) + từ gốc khi ngắn
  const trimmedOrig = result.originalText.trim();
  const isSingleLineShort = !trimmedOrig.includes('\n') && trimmedOrig.length <= 60;
  if (result.phonetic && isSingleLineShort) {
    lines.push(`**${escapeMarkdown(trimmedOrig)}** &nbsp; \`/${result.phonetic}/\``);
    lines.push('');
  } else if (result.phonetic) {
    lines.push(`*Phiên âm:* \`/${result.phonetic}/\``);
    lines.push('');
  }

  // Bản dịch chính
  const formattedTranslation = result.translatedText
    .split('\n')
    .map((line) => `> **${escapeMarkdown(line)}**`)
    .join('\n>\n');
  lines.push(formattedTranslation);

  // Từ điển chi tiết theo từ loại (Danh từ, Động từ, Tính từ...) giống Ddict
  if (result.dictionary && result.dictionary.length > 0) {
    lines.push('');
    lines.push('---');
    for (const section of result.dictionary) {
      lines.push(`*${escapeMarkdown(section.pos)}*`);
      if (section.entries && section.entries.length > 0) {
        for (const entry of section.entries) {
          if (!entry.word) {
            continue;
          }
          const entryReplaceUri = encodeCommandUri('vsTranslate.replaceSelection', {
            ...replaceBase,
            text: entry.word,
          } satisfies ReplaceCommandArgs);
          const rev =
            entry.reverseTranslations && entry.reverseTranslations.length > 0
              ? ` — *${escapeMarkdown(entry.reverseTranslations.join(', '))}*`
              : '';
          lines.push(
            `- **${escapeMarkdown(entry.word)}**${rev} &nbsp;[$(replace)](${entryReplaceUri} "Thay thế bằng từ '${entry.word.replace(/"/g, "'")}'")`
          );
        }
      } else if (section.terms && section.terms.length > 0) {
        lines.push(`- ${section.terms.map((t) => escapeMarkdown(t)).join(', ')}`);
      }
      lines.push('');
    }
  }

  const md = new vscode.MarkdownString(lines.join('\n'));
  md.isTrusted = { enabledCommands: TRUSTED_COMMANDS };
  md.supportThemeIcons = true;
  return md;
}

export function buildErrorCardMarkdown(errorMessage: string, providerName?: string): vscode.MarkdownString {
  const menuUri = encodeCommandUri('vsTranslate.openMenu');
  const providerLabel = providerName ?? PROVIDER_LABELS.google;
  const md = new vscode.MarkdownString(
    [
      `$(warning) **Không thể dịch (${providerLabel})**`,
      '',
      `${escapeMarkdown(errorMessage)}`,
      '',
      `[$(gear) Mở bảng tùy chọn nguồn dịch / cài đặt](${menuUri})`,
    ].join('\n')
  );
  md.isTrusted = { enabledCommands: TRUSTED_COMMANDS };
  md.supportThemeIcons = true;
  return md;
}
