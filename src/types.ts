export type TranslationProvider = 'google' | 'openai' | 'gemini' | 'deepl';

export interface DictionaryEntryDetail {
  word: string;
  reverseTranslations: string[];
}

export interface DictionarySection {
  /** Từ loại (VD: Danh từ, Động từ, Tính từ...) */
  pos: string;
  /** Danh sách các nghĩa chính theo từ loại */
  terms: string[];
  /** Nghĩa chi tiết kèm từ đồng nghĩa ngược giống Ddict */
  entries?: DictionaryEntryDetail[];
}

export interface TranslationResult {
  originalText: string;
  translatedText: string;
  phonetic?: string;
  detectedSourceLang?: string;
  targetLang: string;
  provider: TranslationProvider;
  dictionary?: DictionarySection[];
}

export interface TranslatorOptions {
  provider: TranslationProvider;
  sourceLang: string;
  targetLang: string;
  openaiApiKey?: string;
  openaiModel?: string;
  openaiBaseUrl?: string;
  geminiApiKey?: string;
  geminiModel?: string;
  deeplApiKey?: string;
}

export const LANGUAGE_LABELS: Record<string, string> = {
  auto: 'Tự động nhận diện',
  vi: 'Tiếng Việt',
  en: 'Tiếng Anh',
  ja: 'Tiếng Nhật',
  ko: 'Tiếng Hàn',
  'zh-CN': 'Tiếng Trung (Giản thể)',
  'zh-TW': 'Tiếng Trung (Phồn thể)',
  fr: 'Tiếng Pháp',
  de: 'Tiếng Đức',
  es: 'Tiếng Tây Ban Nha',
  ru: 'Tiếng Nga',
};

export const PROVIDER_LABELS: Record<TranslationProvider, string> = {
  google: 'Google Translate (Miễn phí)',
  openai: 'OpenAI API',
  gemini: 'Google Gemini API',
  deepl: 'DeepL API',
};
