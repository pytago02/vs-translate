import * as vscode from 'vscode';
import {
  buildErrorCardMarkdown,
  buildTranslationCardMarkdown,
  CopyCommandArgs,
  ReplaceCommandArgs,
} from './hoverRenderer';
import { clearTranslationCache, translateText } from './translator';
import { registerPreviewTranslation } from './previewTranslate';
import {
  LANGUAGE_LABELS,
  PROVIDER_LABELS,
  TranslationProvider,
  TranslationResult,
  TranslatorOptions,
} from './types';

interface ActiveTranslationState {
  uri: string;
  range: vscode.Range;
  text: string;
  promise: Promise<TranslationResult>;
}

interface LastEmptyMouseClick {
  uri: string;
  position: vscode.Position;
  timestamp: number;
  intermediateSelections: number;
}

export function activate(context: vscode.ExtensionContext): void {
  let activeState: ActiveTranslationState | undefined;
  let lastEmptyClick: LastEmptyMouseClick | undefined;

  // Thanh trạng thái (Status Bar) giúp bật/tắt nhanh các chế độ như tiện ích Ddict trên trình duyệt
  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'vsTranslate.openMenu';
  context.subscriptions.push(statusBarItem);

  function getOptions(): TranslatorOptions & {
    enableDoubleClick: boolean;
  } {
    const cfg = vscode.workspace.getConfiguration('vsTranslate');
    return {
      provider: cfg.get<TranslationProvider>('provider', 'google'),
      sourceLang: cfg.get<string>('sourceLanguage', 'auto'),
      targetLang: cfg.get<string>('targetLanguage', 'vi'),
      enableDoubleClick: cfg.get<boolean>('enableDoubleClick', true),
      openaiApiKey: cfg.get<string>('openai.apiKey', ''),
      openaiModel: cfg.get<string>('openai.model', 'gpt-4o-mini'),
      openaiBaseUrl: cfg.get<string>('openai.baseUrl', 'https://api.openai.com/v1'),
      geminiApiKey: cfg.get<string>('gemini.apiKey', ''),
      geminiModel: cfg.get<string>('gemini.model', 'gemini-2.5-flash'),
      deeplApiKey: cfg.get<string>('deepl.apiKey', ''),
    };
  }

  function updateStatusBar(): void {
    const opts = getOptions();
    const langCode = opts.targetLang.toUpperCase();
    const modeText = opts.enableDoubleClick ? '2xClick' : 'Phím tắt';
    statusBarItem.text = `$(globe) Dịch: ${langCode} (${modeText})`;
    statusBarItem.tooltip = new vscode.MarkdownString(
      [
        `**VS Translate**`,
        `- Ngôn ngữ đích: **${LANGUAGE_LABELS[opts.targetLang] ?? opts.targetLang}**`,
        `- Nguồn dịch: **${PROVIDER_LABELS[opts.provider]}**`,
        `- Dịch ngay khi Double-Click: **${opts.enableDoubleClick ? 'Bật' : 'Tắt'}**`,
        `- Phím tắt dịch mặc định: nhấn \`Shift\` 2 lần (có thể đổi trong menu)`,
        '',
        `*Nhấn để mở bảng tùy chỉnh nhanh*`,
      ].join('\n')
    );
    statusBarItem.show();
  }

  async function triggerTranslationForEditor(editor: vscode.TextEditor): Promise<void> {
    const sel = editor.selection;
    if (sel.isEmpty) {
      // Nếu chưa bôi đen mà nhấn phím tắt, tự lấy từ tại con trỏ
      const wordRange = editor.document.getWordRangeAtPosition(sel.active);
      if (!wordRange) {
        void vscode.window.setStatusBarMessage('$(info) Hãy bôi đen văn bản cần dịch trước.', 2500);
        return;
      }
      editor.selection = new vscode.Selection(wordRange.start, wordRange.end);
    }

    const currentSel = editor.selection;
    const rawText = editor.document.getText(currentSel);
    const trimmed = rawText.trim();
    if (!trimmed) {
      return;
    }

    const opts = getOptions();
    const translationPromise = translateText(trimmed, opts);

    activeState = {
      uri: editor.document.uri.toString(),
      range: new vscode.Range(currentSel.start, currentSel.end),
      text: trimmed,
      promise: translationPromise,
    };

    // Chờ kết quả (hoặc lỗi) sẵn sàng rồi bung ngay popup Hover tại đúng vùng bôi đen
    let timerDone = false;
    const progressTimeout = setTimeout(() => {
      if (!timerDone) {
        void vscode.window.setStatusBarMessage('$(sync~spin) Đang dịch...', 3000);
      }
    }, 350);

    try {
      await translationPromise;
    } catch {
      // Lỗi sẽ được hiển thị trực tiếp trong thẻ Hover để người dùng dễ xử lý
    } finally {
      timerDone = true;
      clearTimeout(progressTimeout);
      void vscode.window.setStatusBarMessage('', 1);
    }

    // Đợi 40ms để nếu người dùng vừa bấm từ pill Hover cũ thì widget cũ đóng gọn trước khi mở thẻ dịch mới
    setTimeout(() => {
      void vscode.commands.executeCommand('editor.action.showHover');
    }, 40);
  }

  // Nhận diện sự kiện thay đổi vùng chọn: phân biệt Double-Click vào từ vs Kéo chuột bôi đen
  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorSelection((event) => {
      const editor = event.textEditor;
      const sel = editor.selection;
      const docUri = editor.document.uri.toString();

      if (sel.isEmpty) {
        activeState = undefined;

        if (event.kind === vscode.TextEditorSelectionChangeKind.Mouse) {
          lastEmptyClick = {
            uri: docUri,
            position: sel.active,
            timestamp: Date.now(),
            intermediateSelections: 0,
          };
        } else {
          lastEmptyClick = undefined;
        }
        return;
      }

      // Kiểm tra xem vùng chọn hiện tại có còn khớp với bản dịch đang mở không
      if (
        activeState &&
        (activeState.uri !== docUri || !activeState.range.isEqual(new vscode.Range(sel.start, sel.end)))
      ) {
        activeState = undefined;
      }

      // Kiểm tra Double-Click chuột vào một từ
      const now = Date.now();
      let isDoubleClickWord = false;

      if (
        event.kind === vscode.TextEditorSelectionChangeKind.Mouse &&
        lastEmptyClick &&
        lastEmptyClick.uri === docUri &&
        lastEmptyClick.intermediateSelections === 0 &&
        now - lastEmptyClick.timestamp <= 480 &&
        sel.isSingleLine
      ) {
        const wordRange = editor.document.getWordRangeAtPosition(lastEmptyClick.position);
        if (wordRange && wordRange.isEqual(new vscode.Range(sel.start, sel.end))) {
          isDoubleClickWord = true;
        }
      }

      if (lastEmptyClick && !isDoubleClickWord) {
        lastEmptyClick.intermediateSelections += 1;
      }

      const opts = getOptions();

      if (isDoubleClickWord && opts.enableDoubleClick) {
        lastEmptyClick = undefined;
        void triggerTranslationForEditor(editor);
      }
    })
  );

  // HoverProvider: Hiển thị thẻ kết quả dịch khi đã kích hoạt dịch cho vùng bôi đen
  context.subscriptions.push(
    vscode.languages.registerHoverProvider(
      { scheme: '*' },
      {
        async provideHover(document, position): Promise<vscode.Hover | undefined> {
          const editor = vscode.window.activeTextEditor;
          if (!editor || editor.document.uri.toString() !== document.uri.toString()) {
            return undefined;
          }

          const sel = editor.selection;
          if (sel.isEmpty) {
            return undefined;
          }

          if (!sel.contains(position)) {
            return undefined;
          }

          const selRange = new vscode.Range(sel.start, sel.end);
          const opts = getOptions();

          // Chỉ hiện khi đã kích hoạt dịch cho vùng chọn này (Double-click, menu chuột phải hoặc phím tắt)
          if (
            activeState &&
            activeState.uri === document.uri.toString() &&
            activeState.range.isEqual(selRange)
          ) {
            try {
              const result = await activeState.promise;
              const card = buildTranslationCardMarkdown(result, document.uri, selRange);
              return new vscode.Hover(card, selRange);
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              const errCard = buildErrorCardMarkdown(msg, PROVIDER_LABELS[opts.provider]);
              return new vscode.Hover(errCard, selRange);
            }
          }

          return undefined;
        },
      }
    )
  );

  // Lệnh: Dịch đoạn bôi đen (Menu chuột phải / Phím tắt Shift Shift hoặc phím do người dùng đặt)
  context.subscriptions.push(
    vscode.commands.registerCommand('vsTranslate.translateSelection', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        return;
      }
      await triggerTranslationForEditor(editor);
    })
  );

  // Lệnh: Copy bản dịch
  context.subscriptions.push(
    vscode.commands.registerCommand('vsTranslate.copyTranslation', async (args?: CopyCommandArgs) => {
      if (!args?.text) {
        return;
      }
      await vscode.env.clipboard.writeText(args.text);
      void vscode.window.setStatusBarMessage('$(check) Đã copy bản dịch vào Clipboard!', 2500);
    })
  );

  // Lệnh: Thay thế trực tiếp đoạn đang bôi đen bằng bản dịch
  context.subscriptions.push(
    vscode.commands.registerCommand(
      'vsTranslate.replaceSelection',
      async (args?: ReplaceCommandArgs) => {
        if (!args || typeof args.text !== 'string') {
          return;
        }
        const targetEditor =
          vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === args.uri) ??
          vscode.window.activeTextEditor;

        if (!targetEditor) {
          return;
        }

        const replaceRange = new vscode.Range(
          new vscode.Position(args.startLine, args.startChar),
          new vscode.Position(args.endLine, args.endChar)
        );

        const success = await targetEditor.edit((editBuilder) => {
          editBuilder.replace(replaceRange, args.text);
        });

        if (success) {
          activeState = undefined;
          void vscode.window.setStatusBarMessage('$(check) Đã thay thế văn bản bằng bản dịch!', 2500);
        }
      }
    )
  );

  // Lệnh: Đổi phím tắt dịch -> mở trình chỉnh Keyboard Shortcuts đã lọc sẵn lệnh dịch
  context.subscriptions.push(
    vscode.commands.registerCommand('vsTranslate.changeShortcut', async () => {
      await vscode.commands.executeCommand(
        'workbench.action.openGlobalKeybindings',
        'vsTranslate.translateSelection'
      );
      void vscode.window.showInformationMessage(
        'Nhấp đúp vào dòng "VS Translate: Dịch đoạn bôi đen", nhấn tổ hợp phím mới rồi Enter để lưu.'
      );
    })
  );

  // Lệnh: Bật/Tắt tự động dịch khi Double-Click (Chế độ 2)
  context.subscriptions.push(
    vscode.commands.registerCommand('vsTranslate.toggleDoubleClick', async () => {
      const cfg = vscode.workspace.getConfiguration('vsTranslate');
      const current = cfg.get<boolean>('enableDoubleClick', true);
      await cfg.update('enableDoubleClick', !current, vscode.ConfigurationTarget.Global);
      void vscode.window.setStatusBarMessage(
        `$(globe) Dịch ngay khi Double-Click: ${!current ? 'ĐÃ BẬT' : 'ĐÃ TẮT'}`,
        2500
      );
    })
  );

  // Lệnh: Chọn ngôn ngữ đích
  context.subscriptions.push(
    vscode.commands.registerCommand('vsTranslate.selectTargetLanguage', async () => {
      const cfg = vscode.workspace.getConfiguration('vsTranslate');
      const current = cfg.get<string>('targetLanguage', 'vi');
      const items = Object.entries(LANGUAGE_LABELS)
        .filter(([code]) => code !== 'auto')
        .map(([code, label]) => ({
          label: `${code === current ? '$(check) ' : ''}${label}`,
          description: code,
          code,
        }));

      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'Chọn ngôn ngữ đích muốn dịch sang',
      });

      if (picked) {
        await cfg.update('targetLanguage', picked.code, vscode.ConfigurationTarget.Global);
        clearTranslationCache();
      }
    })
  );

  // Lệnh: Chọn nguồn dịch (Google / OpenAI / Gemini / DeepL) + nhắc nhập API Key nếu chưa có
  context.subscriptions.push(
    vscode.commands.registerCommand('vsTranslate.selectProvider', async () => {
      const cfg = vscode.workspace.getConfiguration('vsTranslate');
      const current = cfg.get<TranslationProvider>('provider', 'google');
      const items: Array<{ label: string; description: string; provider: TranslationProvider }> = [
        {
          label: `${current === 'google' ? '$(check) ' : ''}Google Translate (Miễn phí)`,
          description: 'Không cần API Key · Có từ điển, từ loại & phiên âm',
          provider: 'google',
        },
        {
          label: `${current === 'openai' ? '$(check) ' : ''}OpenAI API`,
          description: 'Dùng GPT-4o-mini / Custom Base URL · Cần API Key',
          provider: 'openai',
        },
        {
          label: `${current === 'gemini' ? '$(check) ' : ''}Google Gemini API`,
          description: 'Dùng Gemini 2.5 Flash · Cần API Key',
          provider: 'gemini',
        },
        {
          label: `${current === 'deepl' ? '$(check) ' : ''}DeepL API`,
          description: 'Hỗ trợ DeepL Free (:fx) & Pro · Cần API Key',
          provider: 'deepl',
        },
      ];

      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'Chọn nguồn dịch thuật',
      });

      if (!picked) {
        return;
      }

      await cfg.update('provider', picked.provider, vscode.ConfigurationTarget.Global);
      clearTranslationCache();

      if (picked.provider !== 'google') {
        const keySettingMap: Record<Exclude<TranslationProvider, 'google'>, string> = {
          openai: 'openai.apiKey',
          gemini: 'gemini.apiKey',
          deepl: 'deepl.apiKey',
        };
        const settingName = keySettingMap[picked.provider];
        const existingKey = cfg.get<string>(settingName, '').trim();

        if (!existingKey) {
          const enteredKey = await vscode.window.showInputBox({
            prompt: `Nhập API Key cho ${PROVIDER_LABELS[picked.provider]} (hoặc nhấn Esc để nhập sau trong Settings)`,
            password: true,
            ignoreFocusOut: true,
            placeHolder: 'Nhập API Key...',
          });
          if (enteredKey && enteredKey.trim()) {
            await cfg.update(settingName, enteredKey.trim(), vscode.ConfigurationTarget.Global);
            void vscode.window.showInformationMessage(
              `Đã lưu API Key cho ${PROVIDER_LABELS[picked.provider]}.`
            );
          }
        }
      }
    })
  );

  // Menu điều khiển nhanh khi click vào nút Ddict trên Status Bar hoặc nút bánh răng trong popup
  context.subscriptions.push(
    vscode.commands.registerCommand('vsTranslate.openMenu', async () => {
      const opts = getOptions();
      const targetName = LANGUAGE_LABELS[opts.targetLang] ?? opts.targetLang;

      const items: Array<{ label: string; description?: string; action: string }> = [
        {
          label: '$(globe) Dịch đoạn đang bôi đen ngay',
          description: 'Mặc định: nhấn Shift 2 lần',
          action: 'translate',
        },
        {
          label: '$(keyboard) Đổi phím tắt dịch',
          description: 'Mở Keyboard Shortcuts để đặt phím tắt bạn muốn',
          action: 'shortcut',
        },
        {
          label: `${opts.enableDoubleClick ? '$(zap)' : '$(circle-slash)'} Dịch luôn khi Double-Click vào từ: ${opts.enableDoubleClick ? 'Đang BẬT' : 'Đang TẮT'}`,
          description: 'Nhấn để bật/tắt tự động dịch khi nháy đúp chuột vào từ',
          action: 'toggleDoubleClick',
        },
        {
          label: `$(symbol-string) Đổi ngôn ngữ đích`,
          description: `Hiện tại: ${targetName} (${opts.targetLang})`,
          action: 'lang',
        },
        {
          label: `$(cloud) Đổi nguồn dịch (Provider)`,
          description: `Hiện tại: ${PROVIDER_LABELS[opts.provider]}`,
          action: 'provider',
        },
        {
          label: '$(settings-gear) Mở trang Settings chi tiết (Nhập API Key, Model...)',
          description: 'vsTranslate',
          action: 'settings',
        },
      ];

      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: 'VS Translate — Tùy chỉnh nhanh',
      });

      if (!picked) {
        return;
      }

      switch (picked.action) {
        case 'translate':
          await vscode.commands.executeCommand('vsTranslate.translateSelection');
          break;
        case 'shortcut':
          await vscode.commands.executeCommand('vsTranslate.changeShortcut');
          break;
        case 'toggleDoubleClick':
          await vscode.commands.executeCommand('vsTranslate.toggleDoubleClick');
          break;
        case 'lang':
          await vscode.commands.executeCommand('vsTranslate.selectTargetLanguage');
          break;
        case 'provider':
          await vscode.commands.executeCommand('vsTranslate.selectProvider');
          break;
        case 'settings':
          await vscode.commands.executeCommand('workbench.action.openSettings', 'vsTranslate');
          break;
      }
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('vsTranslate')) {
        clearTranslationCache();
        updateStatusBar();
      }
    })
  );

  registerPreviewTranslation(context, getOptions);

  updateStatusBar();
}

export function deactivate(): void {
  clearTranslationCache();
}
