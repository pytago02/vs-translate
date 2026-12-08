import * as vscode from 'vscode';
import { translateText } from './translator';
import { LANGUAGE_LABELS, PROVIDER_LABELS, TranslationResult, TranslatorOptions } from './types';

export const RESULT_VIEW_ID = 'vsTranslate.resultView';

/**
 * Dịch văn bản đang bôi đen trong các preview dạng Webview (Markdown preview, preview của extension khác...).
 *
 * VS Code không cho extension đọc vùng chọn bên trong Webview của extension khác, nên ta dùng lệnh Copy
 * có sẵn của VS Code (nó chuyển tiếp lệnh copy vào Webview đang focus), đọc clipboard rồi khôi phục lại
 * nội dung clipboard ban đầu của người dùng.
 */
export function registerPreviewTranslation(
  context: vscode.ExtensionContext,
  getOptions: () => TranslatorOptions
): void {
  const resultView = new TranslationResultViewProvider();

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(RESULT_VIEW_ID, resultView, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('vsTranslate.translateWebviewSelection', async () => {
      const text = await readWebviewSelection();
      if (!text) {
        void vscode.window.setStatusBarMessage(
          '$(info) Hãy bôi đen văn bản trong preview trước khi dịch.',
          3000
        );
        return;
      }
      await resultView.reveal();
      resultView.showLoading(text);
      try {
        const result = await translateText(text, getOptions());
        resultView.showResult(result);
      } catch (err) {
        const opts = getOptions();
        resultView.showError(err instanceof Error ? err.message : String(err), PROVIDER_LABELS[opts.provider]);
      }
    })
  );
}

async function readWebviewSelection(): Promise<string | undefined> {
  const original = await vscode.env.clipboard.readText();
  const sentinel = `__vs_translate_${Date.now()}_${Math.random().toString(36).slice(2)}__`;
  await vscode.env.clipboard.writeText(sentinel);

  let copied: string | undefined;
  try {
    await vscode.commands.executeCommand('editor.action.clipboardCopyAction');
    // Lệnh copy trong Webview chạy bất đồng bộ -> chờ clipboard thay đổi (tối đa ~1 giây)
    for (let i = 0; i < 20; i++) {
      const current = await vscode.env.clipboard.readText();
      if (current !== sentinel) {
        copied = current;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    await vscode.env.clipboard.writeText(original);
  }

  const trimmed = copied?.trim();
  return trimmed ? trimmed : undefined;
}

class TranslationResultViewProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private pendingHtmlBody?: string;
  private viewReady?: () => void;

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.onDidReceiveMessage(async (msg: { type?: string; text?: string }) => {
      if (msg?.type === 'copy' && typeof msg.text === 'string') {
        await vscode.env.clipboard.writeText(msg.text);
        void vscode.window.setStatusBarMessage('$(check) Đã copy bản dịch vào Clipboard!', 2500);
      }
    });
    this.render(
      this.pendingHtmlBody ??
        `<p class="muted">Bôi đen văn bản trong preview (Markdown...) rồi nhấn <b>Shift</b> 2 lần, hoặc chuột phải → <b>Dịch đoạn bôi đen</b>.</p>`
    );
    this.pendingHtmlBody = undefined;
    this.viewReady?.();
    this.viewReady = undefined;
  }

  /** Mở panel kết quả mà vẫn giữ focus ở preview. */
  async reveal(): Promise<void> {
    if (this.view) {
      this.view.show(true);
      return;
    }
    const ready = new Promise<void>((resolve) => (this.viewReady = resolve));
    // Lần đầu: mở panel (lệnh .focus sẽ lấy focus) rồi trả focus về preview đang xem
    await vscode.commands.executeCommand(`${RESULT_VIEW_ID}.focus`);
    await Promise.race([ready, new Promise((resolve) => setTimeout(resolve, 1500))]);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
  }

  showLoading(text: string): void {
    this.render(`<div class="orig">${escapeHtml(truncate(text, 300))}</div><p class="muted">Đang dịch...</p>`);
  }

  showError(message: string, providerLabel: string): void {
    this.render(
      `<div class="error"><b>Không thể dịch (${escapeHtml(providerLabel)})</b><br>${escapeHtml(message)}</div>`
    );
  }

  showResult(result: TranslationResult): void {
    const source = (result.detectedSourceLang || 'auto').toUpperCase();
    const target = LANGUAGE_LABELS[result.targetLang] ?? result.targetLang.toUpperCase();
    const parts: string[] = [];

    parts.push(
      `<div class="head"><span class="badge">${escapeHtml(source)} → ${escapeHtml(target)}</span>` +
        `<button id="copy" title="Copy bản dịch">Copy</button></div>`
    );

    const orig = result.originalText.trim();
    const isShort = !orig.includes('\n') && orig.length <= 60;
    parts.push(
      `<div class="orig">${escapeHtml(truncate(orig, 300))}` +
        (result.phonetic && isShort ? ` <span class="phonetic">/${escapeHtml(result.phonetic)}/</span>` : '') +
        `</div>`
    );
    parts.push(`<div class="trans">${escapeHtml(result.translatedText).replace(/\n/g, '<br>')}</div>`);

    for (const section of result.dictionary ?? []) {
      const words =
        section.entries && section.entries.length > 0
          ? section.entries
              .filter((e) => e.word)
              .map(
                (e) =>
                  `<li><b>${escapeHtml(e.word)}</b>` +
                  (e.reverseTranslations.length > 0
                    ? ` <span class="muted">— ${escapeHtml(e.reverseTranslations.join(', '))}</span>`
                    : '') +
                  `</li>`
              )
          : section.terms.map((t) => `<li>${escapeHtml(t)}</li>`);
      parts.push(`<div class="pos">${escapeHtml(section.pos)}</div><ul>${words.join('')}</ul>`);
    }

    this.render(parts.join(''), result.translatedText);
  }

  private render(body: string, copyText?: string): void {
    if (!this.view) {
      this.pendingHtmlBody = body;
      return;
    }
    const nonce = Math.random().toString(36).slice(2);
    this.view.webview.html = `<!DOCTYPE html>
<html lang="vi"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 6px 10px; line-height: 1.5; }
  .head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
  .badge { font-size: 11px; padding: 1px 6px; border-radius: 3px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 2px 10px; border-radius: 2px; cursor: pointer; }
  button:hover { background: var(--vscode-button-hoverBackground); }
  .orig { color: var(--vscode-descriptionForeground); margin-bottom: 4px; white-space: pre-wrap; }
  .phonetic { font-family: var(--vscode-editor-font-family); color: var(--vscode-textLink-foreground); }
  .trans { font-size: 1.15em; font-weight: 600; border-left: 3px solid var(--vscode-textLink-foreground); padding-left: 8px; margin: 6px 0 10px; }
  .pos { font-style: italic; color: var(--vscode-textLink-foreground); margin-top: 6px; }
  ul { margin: 2px 0 6px; padding-left: 18px; }
  .muted { color: var(--vscode-descriptionForeground); }
  .error { color: var(--vscode-errorForeground); }
</style></head>
<body>${body}
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const copyText = ${JSON.stringify(copyText ?? '').replace(/</g, '\u003c')};
  document.getElementById('copy')?.addEventListener('click', () => vscode.postMessage({ type: 'copy', text: copyText }));
</script>
</body></html>`;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
