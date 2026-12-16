/**
 * 교무ON 공통 멀티-AI 설정 모달 UI (Gemini · Groq · OpenRouter · DeepSeek · OpenAI)
 * - 공문/품의 메이커 · 가정통신문 메이커 · 나이스자동입력기 3개 스튜디오가 동일한 키·설정 공유
 * - 할당량 초과(429/402) 시 같은 제공자 다음 모델 → 등록된 다른 제공자로 자동 폴백
 */
(() => {
  const PROVIDERS = [
    {
      id: 'gemini',
      icon: '💎',
      label: 'Gemini',
      fullName: 'Google Gemini',
      hint: 'aistudio.google.com 무료 키 · 할당량 소진 시 Flash Lite / 2.0 등으로 자동 전환',
      placeholder: 'AIza...',
      defaults: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-2.0-flash-lite', 'gemini-2.5-pro'],
    },
    {
      id: 'groq',
      icon: '⚡',
      label: 'Groq',
      fullName: 'Groq (초고속 무료)',
      hint: 'console.groq.com 무료 키 · Llama 3.3 70B / Qwen3 32B 초고속 생성',
      placeholder: 'gsk_...',
      defaults: ['llama-3.3-70b-versatile', 'qwen/qwen3-32b', 'meta-llama/llama-4-scout-17b-16e-instruct', 'llama-3.1-8b-instant', 'gemma2-9b-it'],
    },
    {
      id: 'openrouter',
      icon: '🔀',
      label: 'OpenRouter',
      fullName: 'OpenRouter (무료/유료 통합)',
      hint: 'openrouter.ai 키 · openrouter/free 및 다양한 무료(:free)·유료 모델 자동 라우팅',
      placeholder: 'sk-or-v1-...',
      defaults: [
        'openrouter/free',
        'google/gemini-2.0-flash-exp:free',
        'meta-llama/llama-3.3-70b-instruct:free',
        'qwen/qwen-2.5-72b-instruct:free',
        'deepseek/deepseek-r1:free',
        'mistralai/mistral-small-3.1-24b-instruct:free',
      ],
    },
    {
      id: 'deepseek',
      icon: '🐋',
      label: 'DeepSeek',
      fullName: 'DeepSeek',
      hint: 'platform.deepseek.com 키 · 한국어 작문 품질 우수, 초저가 과금',
      placeholder: 'sk-...',
      defaults: ['deepseek-chat', 'deepseek-reasoner'],
    },
    {
      id: 'openai',
      icon: '🤖',
      label: 'OpenAI',
      fullName: 'OpenAI (ChatGPT)',
      hint: 'platform.openai.com 키 · GPT-4o mini / GPT-4.1 mini / GPT-4o',
      placeholder: 'sk-...',
      defaults: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'],
    },
  ];

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function normalizeClientAiConfig(persisted) {
    const src = (persisted && persisted.aiConfig && typeof persisted.aiConfig === 'object') ? persisted.aiConfig : {};
    const keys = {};
    const models = {};
    PROVIDERS.forEach((p) => {
      keys[p.id] = String((src.keys && src.keys[p.id]) || '').trim();
      models[p.id] = String((src.models && src.models[p.id]) || 'auto').trim() || 'auto';
    });
    if (!keys.gemini && persisted && persisted.geminiApiKey) {
      keys.gemini = String(persisted.geminiApiKey).trim();
    }
    if (models.gemini === 'auto' && persisted && persisted.geminiModel && persisted.geminiModel !== 'auto') {
      models.gemini = String(persisted.geminiModel).trim();
    }
    return {
      primaryProvider: PROVIDERS.some((p) => p.id === src.primaryProvider) ? src.primaryProvider : 'auto',
      autoFallback: src.autoFallback !== false,
      keys,
      models,
    };
  }

  function hasAnyKey(persisted) {
    const cfg = normalizeClientAiConfig(persisted);
    return PROVIDERS.some((p) => Boolean(cfg.keys[p.id]));
  }

  function countKeys(persisted) {
    const cfg = normalizeClientAiConfig(persisted);
    return PROVIDERS.filter((p) => Boolean(cfg.keys[p.id])).length;
  }

  function getConnectedNames(persisted) {
    const cfg = normalizeClientAiConfig(persisted);
    return PROVIDERS.filter((p) => Boolean(cfg.keys[p.id])).map((p) => p.label);
  }

  function ensureStyles() {
    if (document.getElementById('gyomuMultiAiStyles')) return;
    const style = document.createElement('style');
    style.id = 'gyomuMultiAiStyles';
    style.textContent = `
      .mai-modal-box { max-width: 610px !important; }
      .mai-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
      .mai-tab {
        display: inline-flex; align-items: center; gap: 5px;
        padding: 6px 11px; border-radius: 9px;
        border: 1px solid #cbd5e1; background: #f8fafc; color: #334155;
        font-family: inherit; font-size: 12px; font-weight: 800;
        cursor: pointer; transition: all 0.13s ease;
      }
      .mai-tab:hover { background: #eff6ff; border-color: #93c5fd; }
      .mai-tab.active {
        background: #2563eb; border-color: #1d4ed8; color: #ffffff;
        box-shadow: 0 2px 8px rgba(37, 99, 235, 0.25);
      }
      .mai-tab .mai-dot {
        width: 7px; height: 7px; border-radius: 50%; background: #cbd5e1; flex-shrink: 0;
      }
      .mai-tab.has-key .mai-dot { background: #10b981; box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.25); }
      .mai-tab.active.has-key .mai-dot { background: #6ee7b7; }
      .mai-panel {
        background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 11px;
        padding: 12px 13px; display: flex; flex-direction: column; gap: 9px;
      }
      .mai-prov-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .mai-prov-head strong { font-size: 13px; color: #0f172a; }
      .mai-prov-hint { font-size: 11.2px; color: #64748b; line-height: 1.45; }
      .mai-row { display: flex; gap: 6px; align-items: center; }
      .mai-input, .mai-select {
        width: 100%; border: 1px solid #cbd5e1; border-radius: 8px;
        padding: 7px 10px; font-family: inherit; font-size: 12.5px;
        color: #0f172a; background: #ffffff; outline: none;
      }
      .mai-input:focus, .mai-select:focus {
        border-color: #2563eb; box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.14);
      }
      .mai-btn {
        border: 1px solid #cbd5e1; background: #ffffff; color: #334155;
        border-radius: 8px; padding: 7px 11px; font-family: inherit;
        font-size: 11.5px; font-weight: 800; cursor: pointer; white-space: nowrap;
      }
      .mai-btn:hover { background: #f1f5f9; }
      .mai-btn:disabled { opacity: 0.6; cursor: wait; }
      .mai-field-lbl {
        display: flex; align-items: center; justify-content: space-between; gap: 6px;
        font-size: 11.5px; font-weight: 800; color: #334155; margin-bottom: 4px;
      }
      .mai-status { font-weight: 700; color: #2563eb; font-size: 11px; }
      .mai-fallback-box {
        background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 10px;
        padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;
      }
      .mai-chk-line {
        display: flex; align-items: center; gap: 7px;
        font-size: 12px; font-weight: 800; color: #166534; cursor: pointer;
      }
      .mai-order-row {
        display: flex; align-items: center; gap: 8px; font-size: 11.5px; font-weight: 700; color: #334155;
      }
      .mai-order-row select { flex: 1; }
      .mai-connected-summary {
        font-size: 11.5px; color: #1e40af; font-weight: 700;
        background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 9px;
        padding: 8px 11px; line-height: 1.5;
      }
    `;
    document.head.appendChild(style);
  }

  function bindModal({
    api,
    getPersisted,
    setPersisted,
    onSaved,
    showToast,
    modalId = 'aiModal',
    openButtonIds = ['btnOpenAiSettings'],
    studioLabel = '교무ON',
  }) {
    ensureStyles();
    const modal = document.getElementById(modalId);
    if (!modal) return;

    const modalBox = modal.querySelector('.na-modal, .dm-modal, .nm-modal');
    if (modalBox) modalBox.classList.add('mai-modal-box');

    const titleEl = modal.querySelector('h3');
    if (titleEl) {
      titleEl.textContent = `✨ 멀티 AI 설정 (${studioLabel} · 자동 할당량 전환)`;
    }

    const bodyEl = modal.querySelector('.na-modal-body, .dm-modal-body, .nm-modal-body');
    if (!bodyEl) return;

    bodyEl.innerHTML = `
      <div class="mai-connected-summary" id="maiSummaryBox">
        여러 AI API 키(<strong>Gemini · Groq · OpenRouter · DeepSeek · OpenAI</strong>)를 함께 등록해 두면
        <strong>할당량이 차거나 오류가 날 때 다음 모델·다음 AI로 자동 전환</strong>되어 끊김 없이 생성됩니다. (3개 메이커 자동 공유)
      </div>

      <div class="mai-tabs" id="maiProviderTabs"></div>

      <div class="mai-panel">
        <div class="mai-prov-head">
          <strong id="maiProvTitle">Google Gemini</strong>
          <span class="mai-status" id="maiModelStatus"></span>
        </div>
        <div class="mai-prov-hint" id="maiProvHint"></div>
        <div>
          <div class="mai-field-lbl"><span id="maiKeyLabel">API Key</span></div>
          <div class="mai-row">
            <input type="password" id="maiKeyInput" class="mai-input" placeholder="AIza..." autocomplete="off" />
            <button type="button" class="mai-btn" id="maiBtnFetchModels">🔄 모델 조회</button>
          </div>
        </div>
        <div>
          <div class="mai-field-lbl"><span>우선 사용 모델</span></div>
          <select id="maiModelSelect" class="mai-select"></select>
        </div>
      </div>

      <div class="mai-fallback-box">
        <label class="mai-chk-line">
          <input type="checkbox" id="maiAutoFallback" checked />
          <span>🛡️ 할당량 초과(429)·오류 시 다음 모델 / 다음 등록 AI로 자동 전환 (권장)</span>
        </label>
        <div class="mai-order-row">
          <span style="white-space:nowrap;">1순위 AI</span>
          <select id="maiPrimaryProvider" class="mai-select">
            <option value="auto">✨ 자동 순서 (Gemini → Groq → OpenRouter → DeepSeek → OpenAI)</option>
            <option value="gemini">💎 Google Gemini 우선</option>
            <option value="groq">⚡ Groq 우선 (초고속)</option>
            <option value="openrouter">🔀 OpenRouter 우선</option>
            <option value="deepseek">🐋 DeepSeek 우선</option>
            <option value="openai">🤖 OpenAI 우선</option>
          </select>
        </div>
      </div>
    `;

    let draftCfg = normalizeClientAiConfig(getPersisted());
    let activeProvId = 'gemini';
    const liveModelsByProv = {};

    const renderTabs = () => {
      const wrap = document.getElementById('maiProviderTabs');
      if (!wrap) return;
      wrap.innerHTML = PROVIDERS.map((p) => {
        const hasK = Boolean((draftCfg.keys[p.id] || '').trim());
        const activeCls = p.id === activeProvId ? ' active' : '';
        const keyCls = hasK ? ' has-key' : '';
        return `<button type="button" class="mai-tab${activeCls}${keyCls}" data-pid="${p.id}">
          <span class="mai-dot"></span><span>${p.icon} ${escHtml(p.label)}</span>
        </button>`;
      }).join('');
      wrap.querySelectorAll('.mai-tab').forEach((btn) => {
        btn.addEventListener('click', () => {
          commitCurrentInputsToDraft();
          activeProvId = btn.dataset.pid;
          renderTabs();
          renderActiveProviderPanel();
        });
      });
    };

    const populateModelSelect = (pid, liveList = [], recommended = '') => {
      const pMeta = PROVIDERS.find((p) => p.id === pid) || PROVIDERS[0];
      const sel = document.getElementById('maiModelSelect');
      if (!sel) return;
      const list = liveList.length > 0
        ? liveList
        : pMeta.defaults.map((id) => ({ id, displayName: id }));
      const rec = recommended || (list[0] && list[0].id) || pMeta.defaults[0];
      sel.innerHTML = `<option value="auto">${escHtml(`✨ 자동 추천 (${rec} 우선 · 소진 시 다음 모델 자동 전환)`)}</option>`;
      list.forEach((m) => {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.displayName && m.displayName !== m.id ? `${m.id} (${m.displayName})` : m.id;
        sel.appendChild(opt);
      });
      const wanted = draftCfg.models[pid] || 'auto';
      if (wanted !== 'auto' && !Array.from(sel.options).some((o) => o.value === wanted)) {
        const customOpt = document.createElement('option');
        customOpt.value = wanted;
        customOpt.textContent = wanted;
        sel.appendChild(customOpt);
      }
      sel.value = wanted;
    };

    const renderActiveProviderPanel = () => {
      const pMeta = PROVIDERS.find((p) => p.id === activeProvId) || PROVIDERS[0];
      const title = document.getElementById('maiProvTitle');
      const hint = document.getElementById('maiProvHint');
      const keyLbl = document.getElementById('maiKeyLabel');
      const keyInp = document.getElementById('maiKeyInput');
      const statusEl = document.getElementById('maiModelStatus');
      if (title) title.textContent = `${pMeta.icon} ${pMeta.fullName}`;
      if (hint) hint.textContent = pMeta.hint;
      if (keyLbl) keyLbl.textContent = `${pMeta.label} API Key`;
      if (keyInp) {
        keyInp.value = draftCfg.keys[activeProvId] || '';
        keyInp.placeholder = pMeta.placeholder;
      }
      if (statusEl) statusEl.textContent = '';
      populateModelSelect(activeProvId, liveModelsByProv[activeProvId] || []);

      const summary = document.getElementById('maiSummaryBox');
      if (summary) {
        const connected = PROVIDERS.filter((p) => Boolean((draftCfg.keys[p.id] || '').trim())).map((p) => `${p.icon} ${p.label}`);
        summary.innerHTML = connected.length > 0
          ? `✅ 현재 연결됨 (${connected.length}개): <strong>${escHtml(connected.join(' · '))}</strong><br/><span style="font-weight:500;color:#334155;">할당량이 차면 등록된 다음 모델·다음 AI로 자동 전환됩니다. (3개 메이커 자동 공유)</span>`
          : '여러 AI API 키(<strong>Gemini · Groq · OpenRouter · DeepSeek · OpenAI</strong>) 중 하나 이상 입력해 두면 할당량 초과 시 다음 모델·다음 AI로 자동 전환됩니다. (3개 메이커 자동 공유)';
      }
    };

    const commitCurrentInputsToDraft = () => {
      const keyInp = document.getElementById('maiKeyInput');
      const modelSel = document.getElementById('maiModelSelect');
      const primSel = document.getElementById('maiPrimaryProvider');
      const fbChk = document.getElementById('maiAutoFallback');
      if (keyInp) draftCfg.keys[activeProvId] = keyInp.value.trim();
      if (modelSel) draftCfg.models[activeProvId] = modelSel.value || 'auto';
      if (primSel) draftCfg.primaryProvider = primSel.value || 'auto';
      if (fbChk) draftCfg.autoFallback = Boolean(fbChk.checked);
    };

    const fetchModelsForActive = async (forceRefresh = false) => {
      commitCurrentInputsToDraft();
      const pid = activeProvId;
      const key = (draftCfg.keys[pid] || '').trim();
      const statusEl = document.getElementById('maiModelStatus');
      const fetchBtn = document.getElementById('maiBtnFetchModels');
      if (!key) {
        if (forceRefresh && showToast) showToast('API 키를 먼저 입력해 주세요.', 'warn');
        return null;
      }
      if (statusEl) statusEl.textContent = '모델 조회 중…';
      if (fetchBtn) fetchBtn.disabled = true;
      try {
        const res = await api.listModels({ provider: pid, apiKey: key, forceRefresh });
        if (res && res.ok && Array.isArray(res.models) && res.models.length > 0) {
          liveModelsByProv[pid] = res.models;
          if (activeProvId === pid) {
            populateModelSelect(pid, res.models, res.recommended);
            if (statusEl) statusEl.textContent = `${res.models.length}개 동기화됨`;
          }
          return res;
        }
        if (statusEl && activeProvId === pid) statusEl.textContent = (res && res.error) || '조회 실패';
        return res;
      } finally {
        if (fetchBtn) fetchBtn.disabled = false;
      }
    };

    const keyInputEl = document.getElementById('maiKeyInput');
    if (keyInputEl) {
      keyInputEl.addEventListener('input', () => {
        draftCfg.keys[activeProvId] = keyInputEl.value.trim();
        renderTabs();
      });
    }
    const modelSelEl = document.getElementById('maiModelSelect');
    if (modelSelEl) {
      modelSelEl.addEventListener('change', () => {
        draftCfg.models[activeProvId] = modelSelEl.value || 'auto';
      });
    }
    const fetchBtnEl = document.getElementById('maiBtnFetchModels');
    if (fetchBtnEl) {
      fetchBtnEl.addEventListener('click', async () => {
        const res = await fetchModelsForActive(true);
        const pMeta = PROVIDERS.find((p) => p.id === activeProvId) || PROVIDERS[0];
        if (res && res.ok) {
          if (showToast) showToast(`${pMeta.label} 최신 모델 ${res.models.length}개를 불러왔습니다!`, 'success');
        } else if (showToast) {
          showToast((res && res.error) || `${pMeta.label} API 키를 확인해 주세요.`, 'error');
        }
      });
    }

    const openModal = () => {
      draftCfg = normalizeClientAiConfig(getPersisted());
      // 키가 등록된 첫 번째 제공자(또는 1순위 제공자) 탭을 자동으로 열어 편리하게 편집
      if (draftCfg.primaryProvider !== 'auto' && draftCfg.keys[draftCfg.primaryProvider]) {
        activeProvId = draftCfg.primaryProvider;
      } else {
        const firstWithKey = PROVIDERS.find((p) => Boolean(draftCfg.keys[p.id]));
        activeProvId = firstWithKey ? firstWithKey.id : 'gemini';
      }
      const primSel = document.getElementById('maiPrimaryProvider');
      const fbChk = document.getElementById('maiAutoFallback');
      if (primSel) primSel.value = draftCfg.primaryProvider || 'auto';
      if (fbChk) fbChk.checked = draftCfg.autoFallback !== false;

      renderTabs();
      renderActiveProviderPanel();
      modal.classList.remove('hidden');
      if (draftCfg.keys[activeProvId]) {
        fetchModelsForActive(false);
      }
    };

    openButtonIds.forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', openModal);
    });

    const saveBtn = document.getElementById('btnSaveAiSettings');
    if (saveBtn) {
      saveBtn.addEventListener('click', async () => {
        commitCurrentInputsToDraft();
        const res = await api.saveState({
          aiConfig: draftCfg,
          geminiApiKey: draftCfg.keys.gemini || '',
          geminiModel: draftCfg.models.gemini || 'auto',
        });
        if (res && res.state && setPersisted) {
          setPersisted(res.state);
        }
        if (onSaved) onSaved(draftCfg);
        modal.classList.add('hidden');
        const names = PROVIDERS.filter((p) => Boolean(draftCfg.keys[p.id])).map((p) => p.label);
        if (showToast) {
          showToast(
            names.length > 0
              ? `✅ AI 설정 저장 완료 (${names.join(' · ')} · 할당량 초과 시 자동 전환 · 전체 메이커 공유)`
              : '연결된 API 키가 없어 오프라인 모드로 설정했습니다.',
            'success',
          );
        }
      });
    }

    return { openModal };
  }

  window.GyomuAiUi = {
    PROVIDERS,
    normalizeClientAiConfig,
    hasAnyKey,
    countKeys,
    getConnectedNames,
    bindModal,
  };
})();
