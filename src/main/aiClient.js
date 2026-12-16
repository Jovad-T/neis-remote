/**
 * 교무ON 통합 멀티-프로바이더 AI 클라이언트 (무의존성)
 * - 지원 제공자: Google Gemini, Groq, OpenRouter, DeepSeek, OpenAI
 * - 할당량 초과(429/402/RESOURCE_EXHAUSTED/quota/rate limit) 또는 일시 오류(503/500/404) 시
 *   같은 제공자의 다음 모델 → 등록된 다른 제공자의 모델로 자동 전환(Auto-Fallback)
 * - 소진된 (제공자:모델)은 쿨다운 캐시에 기록해 일괄 생성 시 재시도 지연 없이 즉시 우회
 */

const PROVIDER_ORDER = ['gemini', 'groq', 'openrouter', 'deepseek', 'openai'];

const PROVIDER_META = {
  gemini: {
    id: 'gemini',
    name: 'Google Gemini',
    shortName: 'Gemini',
    keyPlaceholder: 'AIza...',
    defaultModels: [
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.0-flash',
      'gemini-2.0-flash-lite',
      'gemini-2.5-pro',
    ],
  },
  groq: {
    id: 'groq',
    name: 'Groq (초고속 무료)',
    shortName: 'Groq',
    keyPlaceholder: 'gsk_...',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModels: [
      'llama-3.3-70b-versatile',
      'qwen/qwen3-32b',
      'meta-llama/llama-4-scout-17b-16e-instruct',
      'llama-3.1-8b-instant',
      'gemma2-9b-it',
    ],
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter (멀티 무료/유료)',
    shortName: 'OpenRouter',
    keyPlaceholder: 'sk-or-v1-...',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModels: [
      'openrouter/free',
      'google/gemini-2.0-flash-exp:free',
      'meta-llama/llama-3.3-70b-instruct:free',
      'qwen/qwen-2.5-72b-instruct:free',
      'deepseek/deepseek-r1:free',
      'mistralai/mistral-small-3.1-24b-instruct:free',
    ],
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    shortName: 'DeepSeek',
    keyPlaceholder: 'sk-...',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModels: [
      'deepseek-chat',
      'deepseek-reasoner',
    ],
  },
  openai: {
    id: 'openai',
    name: 'OpenAI (ChatGPT)',
    shortName: 'OpenAI',
    keyPlaceholder: 'sk-...',
    baseUrl: 'https://api.openai.com/v1',
    defaultModels: [
      'gpt-4o-mini',
      'gpt-4.1-mini',
      'gpt-4o',
    ],
  },
};

const DEFAULT_AI_CONFIG = {
  primaryProvider: 'auto',
  autoFallback: true,
  keys: {
    gemini: '',
    groq: '',
    openrouter: '',
    deepseek: '',
    openai: '',
  },
  models: {
    gemini: 'auto',
    groq: 'auto',
    openrouter: 'auto',
    deepseek: 'auto',
    openai: 'auto',
  },
};

// 제공자별 라이브 모델 목록 캐시 (10분 TTL)
const liveModelCache = new Map(); // provider -> { keyHash, fetchedAt, models }

// 할당량 초과 / 속도 제한 쿨다운 캐시 ("provider:model" -> { until, reason })
const exhaustedCooldownMap = new Map();

function normalizeAiConfig(rawAiConfig, legacyGeminiKey = '', legacyGeminiModel = 'auto') {
  const src = rawAiConfig && typeof rawAiConfig === 'object' ? rawAiConfig : {};
  const srcKeys = src.keys && typeof src.keys === 'object' ? src.keys : {};
  const srcModels = src.models && typeof src.models === 'object' ? src.models : {};

  const keys = {};
  const models = {};
  for (const pid of PROVIDER_ORDER) {
    keys[pid] = String(srcKeys[pid] || '').trim();
    models[pid] = String(srcModels[pid] || 'auto').trim() || 'auto';
  }
  if (!keys.gemini && legacyGeminiKey) {
    keys.gemini = String(legacyGeminiKey).trim();
  }
  if (models.gemini === 'auto' && legacyGeminiModel && legacyGeminiModel !== 'auto') {
    models.gemini = String(legacyGeminiModel).trim();
  }

  const primaryProvider = PROVIDER_ORDER.includes(src.primaryProvider) ? src.primaryProvider : 'auto';
  return {
    primaryProvider,
    autoFallback: src.autoFallback !== false,
    keys,
    models,
  };
}

function hasAnyAiKey(aiConfig, legacyGeminiKey = '') {
  const cfg = normalizeAiConfig(aiConfig, legacyGeminiKey);
  return PROVIDER_ORDER.some((pid) => Boolean(cfg.keys[pid]));
}

function stripThinkingTags(text) {
  return String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function extractJsonObject(text) {
  const cleaned = stripThinkingTags(text)
    .replace(/```json\s*/gi, '')
    .replace(/```/g, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error('AI 응답을 JSON으로 해석하지 못했습니다.');
  }
}

function isQuotaOrRateLimitError(status, msg = '') {
  if (status === 429 || status === 402) return true;
  return /quota|resource_exhausted|rate[\s_-]?limit|too many requests|exceeded|insufficient_quota|credit|billing|limit reached|tokens per minute|requests per/i.test(String(msg || ''));
}

function isDailyQuotaError(status, msg = '') {
  if (status === 402) return true;
  return /per day|daily|insufficient_quota|credit|billing|exhausted.*day|rpd/i.test(String(msg || ''));
}

function isAuthError(status, msg = '') {
  if (status === 401 || status === 403) return true;
  return /invalid.*api.?key|api key not valid|unauthorized|authentication|incorrect api key|invalid_api_key/i.test(String(msg || ''));
}

function parseGeminiVersionScore(id) {
  const m = String(id || '').match(/gemini-(\d+)(?:\.(\d+))?/i);
  const major = m ? parseInt(m[1], 10) : 0;
  const minor = m && m[2] ? parseInt(m[2], 10) : 0;
  const isFlash = /flash/i.test(id) && !/lite/i.test(id);
  const isFlashLite = /flash-lite|lite/i.test(id);
  const isPro = /pro/i.test(id);
  const isPreview = /preview|exp/i.test(id);
  const isLatestAlias = /-latest$/i.test(id);
  let score = major * 10000 + minor * 1000;
  if (isFlash) score += 300;
  else if (isPro) score += 200;
  else if (isFlashLite) score += 120;
  if (isLatestAlias) score += 50;
  if (isPreview) score -= 40;
  return score;
}

/**
 * 특정 제공자의 사용 가능한 최신 모델 목록 조회 (Gemini / Groq / OpenRouter / DeepSeek / OpenAI)
 */
async function listProviderModels(providerId = 'gemini', apiKey = '', { forceRefresh = false } = {}) {
  const pid = PROVIDER_ORDER.includes(providerId) ? providerId : 'gemini';
  const meta = PROVIDER_META[pid];
  const key = String(apiKey || '').trim();
  if (!key) {
    return {
      ok: false,
      provider: pid,
      error: `${meta.shortName} API 키를 먼저 입력해 주세요.`,
      models: meta.defaultModels.map((id) => ({ id, displayName: id })),
      recommended: meta.defaultModels[0],
    };
  }

  const keyHash = `${pid}:${key.slice(0, 6)}:${key.length}`;
  const cached = liveModelCache.get(pid);
  if (!forceRefresh && cached && cached.keyHash === keyHash && Date.now() - cached.fetchedAt < 10 * 60 * 1000 && cached.models.length > 0) {
    return { ok: true, provider: pid, models: cached.models, recommended: cached.models[0].id };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    let resp;
    if (pid === 'gemini') {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}&pageSize=100`;
      resp = await fetch(endpoint, { signal: controller.signal });
    } else {
      const headers = { Authorization: `Bearer ${key}` };
      if (pid === 'openrouter') {
        headers['HTTP-Referer'] = 'https://github.com/Jovad-T/neis-remote';
        headers['X-Title'] = 'GyomuON';
      }
      resp = await fetch(`${meta.baseUrl}/models`, { headers, signal: controller.signal });
    }
    clearTimeout(timer);

    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const msg = (json && json.error && (json.error.message || json.error)) || `HTTP ${resp.status}`;
      return {
        ok: false,
        provider: pid,
        error: `${meta.shortName} API 키 확인 필요 (${msg})`,
        models: meta.defaultModels.map((id) => ({ id, displayName: id })),
        recommended: meta.defaultModels[0],
      };
    }

    let unique = [];
    if (pid === 'gemini') {
      const rawList = Array.isArray(json.models) ? json.models : [];
      const filtered = rawList
        .filter((m) => {
          const id = String(m.name || '').replace(/^models\//, '');
          const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
          if (!methods.includes('generateContent')) return false;
          if (!/^gemini-/i.test(id)) return false;
          if (/embedding|imagen|veo|tts|audio|live|robotics|computer-use|image-generation|gemma|aqa|bisheng/i.test(id)) return false;
          return true;
        })
        .map((m) => {
          const id = String(m.name || '').replace(/^models\//, '');
          return { id, displayName: m.displayName || id, score: parseGeminiVersionScore(id) };
        })
        .sort((a, b) => b.score - a.score || b.id.localeCompare(a.id));

      const seen = new Set();
      for (const item of filtered) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        unique.push({ id: item.id, displayName: item.displayName });
        if (unique.length >= 12) break;
      }
    } else {
      const rawList = Array.isArray(json.data) ? json.data : [];
      const ids = rawList
        .map((m) => ({
          id: String((m && m.id) || '').trim(),
          name: String((m && (m.name || m.id)) || '').trim(),
          pricing: m && m.pricing,
        }))
        .filter((m) => m.id);

      if (pid === 'groq') {
        const filtered = ids.filter((m) => !/whisper|tts|guard|safeguard|prompt-guard|playai|orpheus/i.test(m.id));
        const prioOrder = meta.defaultModels;
        filtered.sort((a, b) => {
          const ia = prioOrder.indexOf(a.id);
          const ib = prioOrder.indexOf(b.id);
          if (ia >= 0 && ib >= 0) return ia - ib;
          if (ia >= 0) return -1;
          if (ib >= 0) return 1;
          return a.id.localeCompare(b.id);
        });
        unique = filtered.slice(0, 14).map((m) => ({ id: m.id, displayName: m.id }));
      } else if (pid === 'openrouter') {
        // 무료 모델(:free) + 한국어 성능 우수 상위 모델을 우선 정렬
        const scored = ids
          .filter((m) => !/image|vision-only|whisper|embed|moderation/i.test(m.id))
          .map((m) => {
            const isFree = /:free$/i.test(m.id) || (m.pricing && String(m.pricing.prompt) === '0' && String(m.pricing.completion) === '0');
            let sc = isFree ? 500 : 0;
            if (/gemini|claude|gpt-4|deepseek|qwen|llama-3\.3|llama-4|mistral-small/i.test(m.id)) sc += 200;
            if (meta.defaultModels.includes(m.id)) sc += 300;
            return { id: m.id, displayName: `${m.id}${isFree && !m.id.endsWith(':free') ? ' (무료)' : ''}`, sc };
          })
          .sort((a, b) => b.sc - a.sc || a.id.localeCompare(b.id));
        const seen = new Set(['openrouter/free']);
        unique = [{ id: 'openrouter/free', displayName: 'openrouter/free (무료 자동 라우터)' }];
        for (const item of scored) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          unique.push({ id: item.id, displayName: item.displayName });
          if (unique.length >= 16) break;
        }
      } else if (pid === 'deepseek') {
        unique = ids.slice(0, 8).map((m) => ({ id: m.id, displayName: m.id }));
      } else if (pid === 'openai') {
        const filtered = ids.filter((m) => /^(?:gpt-4|gpt-5|o1|o3|o4)/i.test(m.id) && !/audio|realtime|transcribe|tts|image|search/i.test(m.id));
        filtered.sort((a, b) => {
          const ia = meta.defaultModels.indexOf(a.id);
          const ib = meta.defaultModels.indexOf(b.id);
          if (ia >= 0 && ib >= 0) return ia - ib;
          if (ia >= 0) return -1;
          if (ib >= 0) return 1;
          return b.id.localeCompare(a.id);
        });
        unique = filtered.slice(0, 12).map((m) => ({ id: m.id, displayName: m.id }));
      }
    }

    if (unique.length === 0) {
      unique = meta.defaultModels.map((id) => ({ id, displayName: id }));
    }

    liveModelCache.set(pid, { keyHash, fetchedAt: Date.now(), models: unique });
    return { ok: true, provider: pid, models: unique, recommended: unique[0].id };
  } catch (err) {
    return {
      ok: false,
      provider: pid,
      error: err && err.name === 'AbortError' ? `${meta.shortName} 모델 조회 시간 초과(12초)` : `${meta.shortName} 네트워크 오류: ${err.message}`,
      models: meta.defaultModels.map((id) => ({ id, displayName: id })),
      recommended: meta.defaultModels[0],
    };
  }
}

async function listGeminiModels(apiKey, opts = {}) {
  return listProviderModels('gemini', apiKey, opts);
}

/**
 * 단일 제공자 + 단일 모델 호출 (Gemini REST / OpenAI-compatible REST)
 */
async function invokeSingleModel({ provider, model, apiKey, prompt, temperature = 0.45, expectJson = false, timeoutMs = 28000 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (provider === 'gemini') {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const generationConfig = { temperature };
      if (expectJson) generationConfig.responseMimeType = 'application/json';

      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig,
        }),
        signal: controller.signal,
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = (json && json.error && json.error.message) || `HTTP ${resp.status}`;
        return { ok: false, status: resp.status, error: msg };
      }
      const outText = json
        && json.candidates
        && json.candidates[0]
        && json.candidates[0].content
        && Array.isArray(json.candidates[0].content.parts)
        ? json.candidates[0].content.parts.map((p) => p.text || '').join('\n').trim()
        : '';
      if (!outText) return { ok: false, status: 200, error: '빈 응답 반환' };
      return { ok: true, text: stripThinkingTags(outText) };
    }

    // OpenAI-compatible (Groq / OpenRouter / DeepSeek / OpenAI)
    const meta = PROVIDER_META[provider];
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    };
    if (provider === 'openrouter') {
      headers['HTTP-Referer'] = 'https://github.com/Jovad-T/neis-remote';
      headers['X-Title'] = 'GyomuON';
    }

    const doOpenAiCall = async (useJsonFormat) => {
      const bodyObj = {
        model,
        messages: [{ role: 'user', content: prompt }],
      };
      // o1/o3/deepseek-reasoner 등은 temperature 제약이 있어 reasoner 제외 시에만 지정
      if (!/^(?:o1|o3|o4)|reasoner/i.test(model)) {
        bodyObj.temperature = temperature;
      }
      if (useJsonFormat && !/reasoner|:free$/i.test(model)) {
        bodyObj.response_format = { type: 'json_object' };
      }

      const resp = await fetch(`${meta.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyObj),
        signal: controller.signal,
      });
      const json = await resp.json().catch(() => ({}));
      return { resp, json };
    };

    let { resp, json } = await doOpenAiCall(expectJson);
    // 일부 OpenAI 호환 모델이 response_format: json_object를 지원하지 않으면 즉시 일반 모드로 재시도
    if (!resp.ok && expectJson && resp.status === 400) {
      const m0 = String((json && json.error && (json.error.message || json.error)) || '');
      if (/response_format|json_object|json mode/i.test(m0)) {
        ({ resp, json } = await doOpenAiCall(false));
      }
    }

    if (!resp.ok) {
      const msg = (json && json.error && (json.error.message || json.error)) || `HTTP ${resp.status}`;
      return { ok: false, status: resp.status, error: String(msg) };
    }

    const rawContent = json
      && Array.isArray(json.choices)
      && json.choices[0]
      && json.choices[0].message
      ? json.choices[0].message.content
      : '';
    const outText = stripThinkingTags(rawContent);
    if (!outText) return { ok: false, status: 200, error: '빈 응답 반환' };
    return { ok: true, text: outText };
  } catch (err) {
    const msg = err && err.name === 'AbortError'
      ? `응답 시간 초과(${Math.round(timeoutMs / 1000)}초)`
      : `네트워크 오류: ${err.message}`;
    return { ok: false, status: 0, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 후보 (제공자, 모델) 리스트를 구성하고 할당량/오류 시 다음 모델 → 다음 제공자로 자동 폴백 호출
 */
async function callAiWithFallback({
  aiConfig = null,
  apiKey = '',
  model = 'auto',
  prompt = '',
  temperature = 0.45,
  expectJson = false,
  timeoutMs = 28000,
}) {
  const cfg = normalizeAiConfig(aiConfig, apiKey, model);

  // 호출할 제공자 순서 결정
  let providersToTry = [];
  if (cfg.primaryProvider !== 'auto' && cfg.keys[cfg.primaryProvider]) {
    providersToTry.push(cfg.primaryProvider);
    if (cfg.autoFallback) {
      for (const pid of PROVIDER_ORDER) {
        if (pid !== cfg.primaryProvider && cfg.keys[pid]) providersToTry.push(pid);
      }
    }
  } else {
    providersToTry = PROVIDER_ORDER.filter((pid) => Boolean(cfg.keys[pid]));
  }

  if (providersToTry.length === 0) {
    return {
      ok: false,
      error: '연결된 AI API 키가 없습니다. 좌측 하단 [✨ AI]에서 Gemini · Groq · OpenRouter · DeepSeek 중 하나 이상의 API 키를 입력해 주세요.',
    };
  }

  // 제공자별 모델 후보 목록 생성
  const allCandidates = [];
  for (const pid of providersToTry) {
    const meta = PROVIDER_META[pid];
    const pKey = cfg.keys[pid];
    const chosenModel = cfg.models[pid] || 'auto';
    let mdlList = [];

    if (chosenModel && chosenModel !== 'auto') {
      mdlList.push(chosenModel);
    }
    if (chosenModel === 'auto' || cfg.autoFallback) {
      const cached = liveModelCache.get(pid);
      if (cached && cached.models && cached.models.length > 0) {
        mdlList.push(...cached.models.slice(0, 4).map((m) => m.id));
      } else if (pid === 'gemini' && chosenModel === 'auto') {
        const live = await listProviderModels('gemini', pKey);
        if (live.ok && live.models.length > 0) {
          mdlList.push(...live.models.slice(0, 4).map((m) => m.id));
        }
      }
      mdlList.push(...meta.defaultModels);
    }

    const seen = new Set();
    for (const mdl of mdlList) {
      if (!mdl || seen.has(mdl)) continue;
      seen.add(mdl);
      allCandidates.push({ provider: pid, model: mdl, apiKey: pKey });
    }
  }

  // 쿨다운 중인 (제공자:모델)은 뒤로 밀어서 정상 모델부터 즉시 시도 (배치 작업 속도 극대화!)
  const now = Date.now();
  const activeCandidates = [];
  const coolingCandidates = [];
  for (const cand of allCandidates) {
    const cd = exhaustedCooldownMap.get(`${cand.provider}:${cand.model}`);
    if (cd && cd.until > now) {
      coolingCandidates.push({ ...cand, until: cd.until });
    } else {
      activeCandidates.push(cand);
    }
  }
  coolingCandidates.sort((a, b) => a.until - b.until);
  const orderedCandidates = activeCandidates.length > 0
    ? [...activeCandidates, ...coolingCandidates.slice(0, 1)]
    : coolingCandidates;

  const skippedAuthProviders = new Set();
  const attempted = [];
  let lastErr = 'AI 호출에 실패했습니다.';
  let switchedFrom = '';

  for (let i = 0; i < orderedCandidates.length; i++) {
    const cand = orderedCandidates[i];
    if (skippedAuthProviders.has(cand.provider)) continue;

    const meta = PROVIDER_META[cand.provider];
    const res = await invokeSingleModel({
      provider: cand.provider,
      model: cand.model,
      apiKey: cand.apiKey,
      prompt,
      temperature,
      expectJson,
      timeoutMs,
    });

    if (res.ok) {
      exhaustedCooldownMap.delete(`${cand.provider}:${cand.model}`);
      const displayModel = `${meta.shortName}/${cand.model}`;
      return {
        ok: true,
        text: res.text,
        provider: cand.provider,
        providerName: meta.shortName,
        model: displayModel,
        rawModel: cand.model,
        switchedFrom,
        attempts: attempted.length + 1,
      };
    }

    const errTag = `${meta.shortName}/${cand.model}`;
    attempted.push(`${errTag}: ${res.error}`);
    lastErr = `${meta.shortName} (${cand.model}): ${res.error}`;

    if (!switchedFrom && i === 0) {
      switchedFrom = errTag;
    }

    // 인증 오류(401/403)는 해당 제공자 전체 스킵 후 다음 제공자로 자동 전환!
    if (isAuthError(res.status, res.error)) {
      skippedAuthProviders.add(cand.provider);
      continue;
    }

    // 할당량/속도제한(429/402/RESOURCE_EXHAUSTED)은 쿨다운 등록 후 다음 모델·제공자로 자동 전환!
    if (isQuotaOrRateLimitError(res.status, res.error)) {
      const cdMs = isDailyQuotaError(res.status, res.error) ? 15 * 60 * 1000 : 90 * 1000;
      exhaustedCooldownMap.set(`${cand.provider}:${cand.model}`, {
        until: Date.now() + cdMs,
        reason: res.error,
      });
      continue;
    }

    if (!cfg.autoFallback) break;
  }

  return {
    ok: false,
    error: attempted.length > 1
      ? `모든 등록 모델(${attempted.length}개) 호출 실패 — 마지막 오류: ${lastErr}`
      : lastErr,
    attempts: attempted,
  };
}

function clearCooldownCache() {
  exhaustedCooldownMap.clear();
}

module.exports = {
  PROVIDER_ORDER,
  PROVIDER_META,
  DEFAULT_AI_CONFIG,
  normalizeAiConfig,
  hasAnyAiKey,
  extractJsonObject,
  stripThinkingTags,
  listProviderModels,
  listGeminiModels,
  callAiWithFallback,
  clearCooldownCache,
};
