import {
  DictionarySection,
  LANGUAGE_LABELS,
  TranslationResult,
  TranslatorOptions,
} from './types';

const POS_VI_MAP: Record<string, string> = {
  noun: 'Danh từ',
  verb: 'Động từ',
  adjective: 'Tính từ',
  adverb: 'Trạng từ',
  pronoun: 'Đại từ',
  preposition: 'Giới từ',
  conjunction: 'Liên từ',
  interjection: 'Thán từ',
  abbreviation: 'Viết tắt',
  'auxiliary verb': 'Trợ động từ',
  'phrasal verb': 'Cụm động từ',
  article: 'Mạo từ',
  prefix: 'Tiền tố',
  suffix: 'Hậu tố',
};

interface GoogleDjResponse {
  sentences?: Array<{
    trans?: string;
    orig?: string;
    src_translit?: string;
    translit?: string;
  }>;
  dict?: Array<{
    pos?: string;
    terms?: string[];
    entry?: Array<{
      word?: string;
      reverse_translation?: string[];
    }>;
  }>;
  src?: string;
}

interface DictionaryApiEntry {
  phonetic?: string;
  phonetics?: Array<{ text?: string }>;
}

const MAX_CACHE_SIZE = 200;
const cache = new Map<string, TranslationResult>();

function getCacheKey(text: string, opts: TranslatorOptions): string {
  return `${opts.provider}|${opts.sourceLang}|${opts.targetLang}|${text}`;
}

function setCache(key: string, value: TranslationResult): void {
  if (cache.size >= MAX_CACHE_SIZE) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

export function clearTranslationCache(): void {
  cache.clear();
}

function localizePos(pos: string, targetLang: string): string {
  const normalized = pos.trim().toLowerCase();
  if (targetLang === 'vi' && POS_VI_MAP[normalized]) {
    return POS_VI_MAP[normalized];
  }
  return pos.charAt(0).toUpperCase() + pos.slice(1);
}

function isSingleEnglishWord(text: string): boolean {
  return /^[a-zA-Z][a-zA-Z'-]{0,40}$/.test(text.trim());
}

/**
 * Tra nhanh phiên âm IPA cho từ đơn tiếng Anh (như Ddict) với timeout ngắn để không làm chậm bản dịch.
 */
async function fetchEnglishIpa(word: string): Promise<string | undefined> {
  if (!isSingleEnglishWord(word)) {
    return undefined;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1200);
  try {
    const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.trim().toLowerCase())}`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      return undefined;
    }
    const data = (await res.json()) as DictionaryApiEntry[];
    if (!Array.isArray(data) || data.length === 0) {
      return undefined;
    }
    const entry = data[0];
    if (entry.phonetic) {
      return entry.phonetic.replace(/^\/|\/$/g, '');
    }
    const found = entry.phonetics?.find((p) => Boolean(p.text))?.text;
    return found ? found.replace(/^\/|\/$/g, '') : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}

export async function translateText(
  rawText: string,
  opts: TranslatorOptions
): Promise<TranslationResult> {
  const text = rawText.trim();
  if (!text) {
    throw new Error('Không có văn bản để dịch.');
  }

  const key = getCacheKey(text, opts);
  const cached = cache.get(key);
  if (cached) {
    return cached;
  }

  let result: TranslationResult;
  switch (opts.provider) {
    case 'openai':
      result = await translateWithOpenAI(text, opts);
      break;
    case 'gemini':
      result = await translateWithGemini(text, opts);
      break;
    case 'deepl':
      result = await translateWithDeepL(text, opts);
      break;
    case 'google':
    default:
      result = await translateWithGoogle(text, opts);
      break;
  }

  setCache(key, result);
  return result;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Endpoint Google miễn phí đôi khi trả về 429/5xx khi gọi dồn dập -> thử lại có backoff.
 */
async function fetchGoogleWithRetry(url: string, maxAttempts = 3): Promise<Response> {
  let lastResponse: Response | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      lastResponse = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      });
      if (lastResponse.ok || (lastResponse.status !== 429 && lastResponse.status < 500)) {
        return lastResponse;
      }
    } catch (err) {
      if (attempt === maxAttempts) {
        throw new Error(
          `Không kết nối được Google Translate: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    } finally {
      clearTimeout(timeout);
    }
    await sleep(400 * attempt);
  }
  if (lastResponse?.status === 429) {
    throw new Error('Google Translate đang giới hạn tần suất (HTTP 429). Vui lòng thử lại sau vài giây.');
  }
  return lastResponse!;
}

async function translateWithGoogle(
  text: string,
  opts: TranslatorOptions
): Promise<TranslationResult> {
  const params = new URLSearchParams({
    client: 'gtx',
    sl: opts.sourceLang || 'auto',
    tl: opts.targetLang || 'vi',
    dj: '1',
  });
  params.append('dt', 't');
  params.append('dt', 'bd');
  params.append('dt', 'rm');
  params.append('q', text);

  const url = `https://translate.googleapis.com/translate_a/single?${params.toString()}`;

  const [response, englishIpa] = await Promise.all([fetchGoogleWithRetry(url), fetchEnglishIpa(text)]);

  if (!response.ok) {
    throw new Error(`Google Translate lỗi HTTP ${response.status}`);
  }

  const data = (await response.json()) as GoogleDjResponse;

  const translatedParts: string[] = [];
  const translitParts: string[] = [];

  for (const s of data.sentences ?? []) {
    if (s.trans) {
      translatedParts.push(s.trans);
    }
    if (s.src_translit) {
      translitParts.push(s.src_translit);
    }
  }

  const translatedText = translatedParts.join('').trim();
  if (!translatedText) {
    throw new Error('Không nhận được kết quả dịch từ Google Translate.');
  }

  const phonetic = englishIpa || translitParts.join(' ').trim() || undefined;

  const dictionary: DictionarySection[] = (data.dict ?? [])
    .filter((d) => d.pos && ((d.terms && d.terms.length > 0) || (d.entry && d.entry.length > 0)))
    .map((d) => ({
      pos: localizePos(d.pos!, opts.targetLang),
      terms: (d.terms ?? []).slice(0, 6),
      entries: (d.entry ?? []).slice(0, 5).map((e) => ({
        word: e.word ?? '',
        reverseTranslations: (e.reverse_translation ?? []).slice(0, 4),
      })),
    }));

  return {
    originalText: text,
    translatedText,
    phonetic,
    detectedSourceLang: data.src,
    targetLang: opts.targetLang,
    provider: 'google',
    dictionary: dictionary.length > 0 ? dictionary : undefined,
  };
}

interface AiStructuredTranslation {
  translatedText: string;
  phonetic?: string;
  detectedSourceLang?: string;
  dictionary?: Array<{
    pos: string;
    terms: string[];
    entries?: Array<{
      word: string;
      reverseTranslations: string[];
    }>;
  }>;
}

function buildAiSystemPrompt(targetLang: string, sourceLang: string, isShortTerm: boolean): string {
  const targetName = LANGUAGE_LABELS[targetLang] ?? targetLang;
  const sourceInstruction =
    sourceLang && sourceLang !== 'auto'
      ? `The source language is "${sourceLang}".`
      : 'Detect the source language automatically.';

  return [
    `You are an accurate dictionary and translation engine similar to Ddict.`,
    `${sourceInstruction} Translate the user's input into "${targetName}" (code: "${targetLang}").`,
    `Return ONLY valid JSON matching this schema:`,
    `{`,
    `  "translatedText": "string (natural translation, preserving code placeholders/formatting if multi-line)",`,
    `  "phonetic": "string or null (IPA pronunciation without slashes if input is a word or short phrase, else null)",`,
    `  "detectedSourceLang": "string (ISO language code, e.g. en, vi, ja)",`,
    isShortTerm
      ? `  "dictionary": [ { "pos": "part of speech in ${targetName} (e.g. Danh từ, Động từ, Tính từ)", "terms": ["meaning 1", "meaning 2"], "entries": [ { "word": "meaning", "reverseTranslations": ["synonym 1", "synonym 2"] } ] } ]`
      : `  "dictionary": []`,
    `}`,
  ].join('\n');
}

function parseAiJson(raw: string): AiStructuredTranslation {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  return JSON.parse(cleaned) as AiStructuredTranslation;
}

async function translateWithOpenAI(
  text: string,
  opts: TranslatorOptions
): Promise<TranslationResult> {
  const apiKey = opts.openaiApiKey?.trim();
  if (!apiKey) {
    throw new Error(
      'Chưa nhập OpenAI API Key. Vui lòng mở Settings (vsTranslate.openai.apiKey) hoặc đổi nguồn dịch sang Google Translate.'
    );
  }

  const baseUrl = (opts.openaiBaseUrl?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = opts.openaiModel?.trim() || 'gpt-4o-mini';
  const isShortTerm = text.split(/\s+/).length <= 4 && text.length <= 50;

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: buildAiSystemPrompt(opts.targetLang, opts.sourceLang, isShortTerm),
        },
        {
          role: 'user',
          content: text,
        },
      ],
    }),
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(`OpenAI API lỗi (${response.status}): ${errBody.slice(0, 160) || response.statusText}`);
  }

  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = json.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error('OpenAI không trả về nội dung dịch.');
  }

  const parsed = parseAiJson(content);
  return {
    originalText: text,
    translatedText: parsed.translatedText,
    phonetic: parsed.phonetic || undefined,
    detectedSourceLang: parsed.detectedSourceLang || undefined,
    targetLang: opts.targetLang,
    provider: 'openai',
    dictionary: parsed.dictionary && parsed.dictionary.length > 0 ? parsed.dictionary : undefined,
  };
}

async function translateWithGemini(
  text: string,
  opts: TranslatorOptions
): Promise<TranslationResult> {
  const apiKey = opts.geminiApiKey?.trim();
  if (!apiKey) {
    throw new Error(
      'Chưa nhập Gemini API Key. Vui lòng mở Settings (vsTranslate.gemini.apiKey) hoặc đổi nguồn dịch sang Google Translate.'
    );
  }

  const model = opts.geminiModel?.trim() || 'gemini-2.5-flash';
  const isShortTerm = text.split(/\s+/).length <= 4 && text.length <= 50;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: buildAiSystemPrompt(opts.targetLang, opts.sourceLang, isShortTerm) }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text }],
        },
      ],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(`Gemini API lỗi (${response.status}): ${errBody.slice(0, 160) || response.statusText}`);
  }

  const json = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const content = json.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!content) {
    throw new Error('Gemini không trả về nội dung dịch.');
  }

  const parsed = parseAiJson(content);
  return {
    originalText: text,
    translatedText: parsed.translatedText,
    phonetic: parsed.phonetic || undefined,
    detectedSourceLang: parsed.detectedSourceLang || undefined,
    targetLang: opts.targetLang,
    provider: 'gemini',
    dictionary: parsed.dictionary && parsed.dictionary.length > 0 ? parsed.dictionary : undefined,
  };
}

function mapDeepLLang(code: string, isTarget: boolean): string {
  const upper = code.toUpperCase();
  if (upper === 'ZH-CN') {
    return isTarget ? 'ZH-HANS' : 'ZH';
  }
  if (upper === 'ZH-TW') {
    return isTarget ? 'ZH-HANT' : 'ZH';
  }
  if (upper === 'EN' && isTarget) {
    return 'EN-US';
  }
  return upper;
}

async function translateWithDeepL(
  text: string,
  opts: TranslatorOptions
): Promise<TranslationResult> {
  const apiKey = opts.deeplApiKey?.trim();
  if (!apiKey) {
    throw new Error(
      'Chưa nhập DeepL API Key. Vui lòng mở Settings (vsTranslate.deepl.apiKey) hoặc đổi nguồn dịch sang Google Translate.'
    );
  }

  const isFree = apiKey.endsWith(':fx');
  const endpoint = isFree
    ? 'https://api-free.deepl.com/v2/translate'
    : 'https://api.deepl.com/v2/translate';

  const body: Record<string, unknown> = {
    text: [text],
    target_lang: mapDeepLLang(opts.targetLang, true),
  };
  if (opts.sourceLang && opts.sourceLang !== 'auto') {
    body.source_lang = mapDeepLLang(opts.sourceLang, false);
  }

  // Bổ sung tra cứu từ điển/phiên âm song song cho từ ngắn để giữ trải nghiệm giống Ddict
  const isShortTerm = text.split(/\s+/).length <= 3 && text.length <= 40;
  const dictFallbackPromise = isShortTerm
    ? translateWithGoogle(text, { ...opts, provider: 'google' }).catch(() => undefined)
    : Promise.resolve(undefined);

  const [response, dictFallback] = await Promise.all([
    fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `DeepL-Auth-Key ${apiKey}`,
      },
      body: JSON.stringify(body),
    }),
    dictFallbackPromise,
  ]);

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(`DeepL API lỗi (${response.status}): ${errBody.slice(0, 160) || response.statusText}`);
  }

  const json = (await response.json()) as {
    translations?: Array<{ text?: string; detected_source_language?: string }>;
  };
  const first = json.translations?.[0];
  if (!first?.text) {
    throw new Error('DeepL không trả về nội dung dịch.');
  }

  return {
    originalText: text,
    translatedText: first.text,
    phonetic: dictFallback?.phonetic,
    detectedSourceLang: first.detected_source_language?.toLowerCase() ?? dictFallback?.detectedSourceLang,
    targetLang: opts.targetLang,
    provider: 'deepl',
    dictionary: dictFallback?.dictionary,
  };
}
