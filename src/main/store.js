const fs = require('fs');
const path = require('path');
const { DEFAULT_CONFIG } = require('../data/defaults');
const { DEFAULT_DOC_MAKER_STATE } = require('../data/docMakerDefaults');
const { DEFAULT_NOTICE_MAKER_STATE, DEFAULT_SCHOOL_TEMPLATE } = require('../data/noticeMakerDefaults');
const { DEFAULT_NEIS_AUTO_STATE } = require('../data/neisAutoDefaults');
const { normalizeAiConfig } = require('./aiClient');

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * 이전 버전 설정 → 최신 기본 버튼 프리셋 반영 (사용자가 추가한 버튼·그룹은 그대로 유지)
 */
const RETIRED_DEFAULT_IDS = [
  'btn-custom-gdrive',
  'btn-custom-docs',
  'btn-site-schoolinfo',
  'btn-site-edunet',
  'btn-site-gdrive',
  'btn-site-moe',
  'btn-custom-notepad',
  'btn-edu-official',
  'btn-edu-form',
  'btn-neis-subject',
  'btn-neis-record',
];

const V8_EDUFINE_REFRESH_IDS = new Set([
  'btn-edu-approve',
  'btn-edu-progress',
  'btn-edu-gongram',
  'btn-edu-draft',
  'btn-edu-drafted',
  'btn-edu-ledger',
]);

const V9_REFRESH_IDS = new Set([
  'btn-edu-pumui',
]);

const V16_NEIS_REFRESH_IDS = new Set([
  'btn-neis-attendance-subject',
  'btn-neis-leave',
  'btn-neis-daily',
  'btn-neis-trip',
]);

const V14_NEIS_REFRESH_IDS = new Set([
  'btn-neis-daily',
  'btn-neis-trip',
  'btn-neis-pay',
]);

function migrateConfig(saved) {
  if (!saved || typeof saved !== 'object') return saved;
  const fromVersion = Number(saved.version) || 1;
  if (fromVersion >= DEFAULT_CONFIG.version) return saved;

  const next = { ...saved };
  const defaultsById = new Map(DEFAULT_CONFIG.buttons.map((b) => [b.id, b]));

  if (Array.isArray(saved.buttons)) {
    const kept = saved.buttons
      .filter((b) => !RETIRED_DEFAULT_IDS.includes(b.id))
      .map((b) => {
        const def = defaultsById.get(b.id);
        if (!def) return b;
        // 기본 버튼은 메뉴 키워드·색상을 최신 프리셋으로, 이름·표시여부·메뉴ID는 사용자 값 유지
        const refreshPath = (fromVersion < 8 && V8_EDUFINE_REFRESH_IDS.has(b.id))
          || (fromVersion < 9 && V9_REFRESH_IDS.has(b.id))
          || (fromVersion < 14 && V14_NEIS_REFRESH_IDS.has(b.id))
          || (fromVersion < 15 && b.id === 'btn-neis-attendance')
          || (fromVersion < 16 && V16_NEIS_REFRESH_IDS.has(b.id))
          || (fromVersion < 18 && (b.id === 'btn-neis-attendance' || b.id === 'btn-neis-attendance-subject'));
        const refreshLabel = fromVersion < 11 && b.id === 'btn-neis-attendance' && b.label === '출결';
        const refreshAutoSearch = fromVersion < 19 && b.id === 'btn-neis-attendance';
        return {
          ...def,
          label: refreshLabel ? def.label : (b.label || def.label),
          enabled: b.enabled !== false,
          menuId: b.menuId || def.menuId || '',
          menuPath: (!refreshPath && Array.isArray(b.menuPath) && b.menuPath.length > 0) ? b.menuPath : (def.menuPath || []),
          autoClickSearch: refreshAutoSearch ? Boolean(def.autoClickSearch) : (b.autoClickSearch !== undefined ? Boolean(b.autoClickSearch) : Boolean(def.autoClickSearch)),
          groupId: b.groupId || def.groupId,
        };
      });
    const existingIds = new Set(kept.map((b) => b.id));
    for (let i = 0; i < DEFAULT_CONFIG.buttons.length; i++) {
      const def = DEFAULT_CONFIG.buttons[i];
      if (existingIds.has(def.id)) continue;
      // 같은 그룹 내 다음 기본 버튼 앞에 자연스럽게 삽입
      let insertAt = -1;
      for (let j = i + 1; j < DEFAULT_CONFIG.buttons.length; j++) {
        const nextDef = DEFAULT_CONFIG.buttons[j];
        if (nextDef.groupId !== def.groupId) break;
        const foundIdx = kept.findIndex((b) => b.id === nextDef.id);
        if (foundIdx !== -1) {
          insertAt = foundIdx;
          break;
        }
      }
      if (insertAt !== -1) {
        kept.splice(insertAt, 0, deepClone(def));
      } else {
        kept.push(deepClone(def));
      }
      existingIds.add(def.id);
    }
    // v7: K-에듀파인 그룹에서 결재 → 진행 → 공람을 맨 앞으로 정렬
    if (fromVersion < 7) {
      const priorityIds = ['btn-edu-approve', 'btn-edu-progress', 'btn-edu-gongram'];
      const eduIndices = kept
        .map((b, i) => (b.groupId === 'grp-edufine' ? i : -1))
        .filter((i) => i !== -1);
      if (eduIndices.length > 0) {
        const eduBtns = eduIndices.map((i) => kept[i]);
        const head = priorityIds
          .map((pid) => eduBtns.find((b) => b.id === pid))
          .filter(Boolean);
        const rest = eduBtns.filter((b) => !priorityIds.includes(b.id));
        const reordered = [...head, ...rest];
        eduIndices.forEach((slotIdx, idx) => {
          kept[slotIdx] = reordered[idx];
        });
      }
    }
    // v10: 사용자가 임시로 추가했던 중복 '품의등록' 버튼 제거 ('품의' 기본 버튼은 유지)
    if (fromVersion < 10) {
      for (let i = kept.length - 1; i >= 0; i--) {
        if (kept[i] && kept[i].id !== 'btn-edu-pumui' && (kept[i].label || '').trim() === '품의등록') {
          kept.splice(i, 1);
        }
      }
    }
    next.buttons = kept;
  }

  if (Array.isArray(saved.groups)) {
    const defaultGroups = new Map(DEFAULT_CONFIG.groups.map((g) => [g.id, g]));
    const updatedGroups = saved.groups.map((g) => (defaultGroups.has(g.id) ? { ...defaultGroups.get(g.id) } : g));
    const existingGroupIds = new Set(updatedGroups.map((g) => g.id));
    // 새로 추가된 기본 그룹(예: grp-tools)을 기본 위치(grp-edufine 바로 뒤)에 삽입
    for (const defGrp of DEFAULT_CONFIG.groups) {
      if (!existingGroupIds.has(defGrp.id)) {
        const eduIdx = updatedGroups.findIndex((g) => g.id === 'grp-edufine');
        if (defGrp.id === 'grp-tools' && eduIdx !== -1) {
          updatedGroups.splice(eduIdx + 1, 0, deepClone(defGrp));
        } else {
          updatedGroups.push(deepClone(defGrp));
        }
      }
    }
    // v6: 불필요한 사이트 버튼 정리 후 1줄 표시로 전환 및 빈 grp-custom 그룹 제거
    if (fromVersion < 6) {
      next.toolbarLayout = 'single-row';
      const hasCustomBtns = Array.isArray(next.buttons) && next.buttons.some((b) => b.groupId === 'grp-custom');
      if (!hasCustomBtns) {
        const idx = updatedGroups.findIndex((g) => g.id === 'grp-custom');
        if (idx !== -1) updatedGroups.splice(idx, 1);
      }
    }
    next.groups = updatedGroups;
  }

  next.version = DEFAULT_CONFIG.version;
  return next;
}

function mergeConfig(defaults, saved) {
  if (!saved || typeof saved !== 'object') return deepClone(defaults);
  const result = deepClone(defaults);

  for (const key of Object.keys(saved)) {
    if (key === 'keepAlive' || key === 'windowBounds' || key === 'learnedUrls' || key === 'discoveredMenus') {
      result[key] = Object.assign({}, result[key], saved[key]);
    } else if (key === 'docMaker') {
      const base = deepClone(DEFAULT_DOC_MAKER_STATE);
      const inc = saved.docMaker && typeof saved.docMaker === 'object' ? saved.docMaker : {};
      result.docMaker = {
        ...base,
        ...inc,
        profile: Object.assign({}, base.profile, inc.profile || {}),
        savedTemplates: Array.isArray(inc.savedTemplates) ? inc.savedTemplates : [],
        recentDocs: Array.isArray(inc.recentDocs) ? inc.recentDocs : [],
      };
    } else if (key === 'noticeMaker') {
      const base = deepClone(DEFAULT_NOTICE_MAKER_STATE);
      const inc = saved.noticeMaker && typeof saved.noticeMaker === 'object' ? saved.noticeMaker : {};
      result.noticeMaker = {
        ...base,
        ...inc,
        schoolTemplate: Object.assign({}, deepClone(DEFAULT_SCHOOL_TEMPLATE), inc.schoolTemplate || {}),
        savedTemplates: Array.isArray(inc.savedTemplates) ? inc.savedTemplates : [],
        recentNotices: Array.isArray(inc.recentNotices) ? inc.recentNotices : [],
      };
    } else if (key === 'neisAuto') {
      const base = deepClone(DEFAULT_NEIS_AUTO_STATE);
      const inc = saved.neisAuto && typeof saved.neisAuto === 'object' ? saved.neisAuto : {};
      result.neisAuto = {
        ...base,
        ...inc,
        datasets: Object.assign({}, base.datasets, inc.datasets || {}),
        neisGroups: Object.assign({}, base.neisGroups || {}, inc.neisGroups || {}),
      };
    } else if (saved[key] !== undefined) {
      result[key] = saved[key];
    }
  }
  if (!result.docMaker) {
    result.docMaker = deepClone(DEFAULT_DOC_MAKER_STATE);
  }
  if (!result.noticeMaker) {
    result.noticeMaker = deepClone(DEFAULT_NOTICE_MAKER_STATE);
  }
  if (!result.neisAuto) {
    result.neisAuto = deepClone(DEFAULT_NEIS_AUTO_STATE);
  }
  return result;
}

class ConfigStore {
  constructor(userDataPath) {
    this.filePath = path.join(userDataPath, 'my-neis-remote-config.json');
    this.config = this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        const migrated = migrateConfig(parsed);
        const merged = mergeConfig(DEFAULT_CONFIG, migrated);
        if (migrated !== parsed) {
          this.config = merged;
          this.save();
        }
        return merged;
      }
    } catch (err) {
      console.error('[ConfigStore] Failed to load config:', err);
    }
    return deepClone(DEFAULT_CONFIG);
  }

  save() {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tempPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tempPath, JSON.stringify(this.config, null, 2), 'utf8');
      fs.renameSync(tempPath, this.filePath);
      return true;
    } catch (err) {
      console.error('[ConfigStore] Failed to save config:', err);
      return false;
    }
  }

  getAll() {
    return this.config;
  }

  update(patch) {
    this.config = mergeConfig(this.config, patch);
    this.save();
    return this.config;
  }

  setLearnedUrl(officeCode, service, url) {
    if (!officeCode || !service || !url) return;
    if (!this.config.learnedUrls[officeCode]) {
      this.config.learnedUrls[officeCode] = {};
    }
    this.config.learnedUrls[officeCode][service] = url;
    this.save();
  }

  saveDiscoveredMenus(service, menus) {
    if (!service || !Array.isArray(menus)) return;
    const existing = this.config.discoveredMenus[service] || [];
    const byKey = new Map();
    for (const m of existing) {
      const k = (m.menuId || m.title || '').trim();
      if (k) byKey.set(k, m);
    }
    for (const m of menus) {
      const k = (m.menuId || m.title || '').trim();
      if (k) byKey.set(k, m);
    }
    this.config.discoveredMenus[service] = Array.from(byKey.values()).slice(0, 600);
    this.save();
  }

  exportToFile(targetPath) {
    const payload = {
      exportedAt: new Date().toISOString(),
      app: 'my-neis-remote',
      config: this.config,
    };
    fs.writeFileSync(targetPath, JSON.stringify(payload, null, 2), 'utf8');
  }

  importFromFile(sourcePath) {
    const raw = fs.readFileSync(sourcePath, 'utf8');
    const parsed = JSON.parse(raw);
    const incoming = migrateConfig(parsed.config || parsed);
    this.config = mergeConfig(DEFAULT_CONFIG, incoming);
    this.save();
    return this.config;
  }

  getDocMakerState() {
    if (!this.config.docMaker) {
      this.config.docMaker = deepClone(DEFAULT_DOC_MAKER_STATE);
    }
    const aiConfig = normalizeAiConfig(
      this.config.docMaker.aiConfig,
      this.config.docMaker.geminiApiKey || '',
      this.config.docMaker.geminiModel || 'auto',
    );
    this.config.docMaker.aiConfig = aiConfig;
    this.config.docMaker.geminiApiKey = aiConfig.keys.gemini || '';
    this.config.docMaker.geminiModel = aiConfig.models.gemini || 'auto';
    return this.config.docMaker;
  }

  updateDocMakerState(patch) {
    const cur = this.getDocMakerState();
    const p = patch || {};
    const curAi = normalizeAiConfig(cur.aiConfig, cur.geminiApiKey, cur.geminiModel);
    let nextAi = curAi;
    if (p.aiConfig && typeof p.aiConfig === 'object') {
      nextAi = normalizeAiConfig({
        primaryProvider: p.aiConfig.primaryProvider !== undefined ? p.aiConfig.primaryProvider : curAi.primaryProvider,
        autoFallback: p.aiConfig.autoFallback !== undefined ? p.aiConfig.autoFallback : curAi.autoFallback,
        keys: Object.assign({}, curAi.keys, p.aiConfig.keys || {}),
        models: Object.assign({}, curAi.models, p.aiConfig.models || {}),
      });
    } else if (p.geminiApiKey !== undefined || p.geminiModel !== undefined) {
      nextAi = normalizeAiConfig({
        ...curAi,
        keys: { ...curAi.keys, ...(p.geminiApiKey !== undefined ? { gemini: p.geminiApiKey } : {}) },
        models: { ...curAi.models, ...(p.geminiModel !== undefined ? { gemini: p.geminiModel } : {}) },
      });
    }
    const next = {
      ...cur,
      ...p,
      aiConfig: nextAi,
      geminiApiKey: nextAi.keys.gemini || '',
      geminiModel: nextAi.models.gemini || 'auto',
      profile: Object.assign({}, cur.profile || DEFAULT_DOC_MAKER_STATE.profile, p.profile || {}),
    };
    if (Array.isArray(p.savedTemplates)) next.savedTemplates = p.savedTemplates;
    if (Array.isArray(p.recentDocs)) next.recentDocs = p.recentDocs.slice(0, 20);
    this.config.docMaker = next;
    this.save();
    return this.config.docMaker;
  }

  getNoticeMakerState() {
    if (!this.config.noticeMaker) {
      this.config.noticeMaker = deepClone(DEFAULT_NOTICE_MAKER_STATE);
    }
    const shared = this.getDocMakerState();
    return {
      ...this.config.noticeMaker,
      schoolTemplate: Object.assign({}, deepClone(DEFAULT_SCHOOL_TEMPLATE), this.config.noticeMaker.schoolTemplate || {}),
      profile: deepClone(shared.profile || DEFAULT_DOC_MAKER_STATE.profile),
      aiConfig: deepClone(shared.aiConfig),
      geminiApiKey: shared.geminiApiKey || '',
      geminiModel: shared.geminiModel || 'auto',
    };
  }

  updateNoticeMakerState(patch) {
    const cur = this.config.noticeMaker || deepClone(DEFAULT_NOTICE_MAKER_STATE);
    const p = patch || {};
    // 학교 프로필·멀티 AI 설정은 공문/품의·가정통신문·나이스자동입력기 전체 양방향 공유
    const sharedPatch = {};
    if (p.profile) sharedPatch.profile = p.profile;
    if (p.aiConfig) sharedPatch.aiConfig = p.aiConfig;
    if (p.geminiApiKey !== undefined) sharedPatch.geminiApiKey = p.geminiApiKey;
    if (p.geminiModel !== undefined) sharedPatch.geminiModel = p.geminiModel;
    if (Object.keys(sharedPatch).length > 0) {
      this.updateDocMakerState(sharedPatch);
    }

    const next = { ...cur };
    if (p.paperStyle !== undefined) next.paperStyle = p.paperStyle;
    if (p.senderSuffix !== undefined) next.senderSuffix = p.senderSuffix;
    if (p.showStampHint !== undefined) next.showStampHint = Boolean(p.showStampHint);
    if (p.noticeSeq !== undefined) next.noticeSeq = Number(p.noticeSeq) || cur.noticeSeq;
    if (p.schoolTemplate && typeof p.schoolTemplate === 'object') {
      next.schoolTemplate = Object.assign(
        {},
        deepClone(DEFAULT_SCHOOL_TEMPLATE),
        cur.schoolTemplate || {},
        p.schoolTemplate,
      );
    }
    if (Array.isArray(p.savedTemplates)) next.savedTemplates = p.savedTemplates.slice(0, 40);
    if (Array.isArray(p.recentNotices)) next.recentNotices = p.recentNotices.slice(0, 20);

    this.config.noticeMaker = next;
    this.save();
    return this.getNoticeMakerState();
  }

  getNeisAutoState() {
    if (!this.config.neisAuto) {
      this.config.neisAuto = deepClone(DEFAULT_NEIS_AUTO_STATE);
    }
    const rawDs = this.config.neisAuto.datasets || {};
    const mergedDs = Object.assign({}, deepClone(DEFAULT_NEIS_AUTO_STATE.datasets), rawDs);
    const mergedArchive = Object.assign({}, deepClone(DEFAULT_NEIS_AUTO_STATE.nugaArchive), this.config.neisAuto.nugaArchive || {});
    // 구버전 단일 creative / creativeNuga / nuga 데이터셋 자동 마이그레이션 (기존 자율·자치 데이터 보존!)
    if (Array.isArray(rawDs.creative) && rawDs.creative.length > 0 && mergedDs.creative_auto.length === 0) {
      mergedDs.creative_auto = rawDs.creative;
    }
    if (Array.isArray(rawDs.creativeNuga) && rawDs.creativeNuga.length > 0 && mergedDs.creativeNuga_auto.length === 0) {
      mergedDs.creativeNuga_auto = rawDs.creativeNuga;
    }
    if (Array.isArray(rawDs.nuga) && rawDs.nuga.length > 0 && mergedDs.behaviorNuga.length === 0 && mergedDs.creativeNuga_auto.length === 0) {
      mergedDs.behaviorNuga = rawDs.nuga;
    }
    delete mergedDs.creative;
    delete mergedDs.creativeNuga;
    delete mergedDs.nuga;
    const activeMode = this.config.neisAuto.activeMode === 'nuga' ? 'behaviorNuga' : (this.config.neisAuto.activeMode || 'setuk');
    const shared = this.getDocMakerState();
    return {
      ...this.config.neisAuto,
      activeMode,
      useNugaForAi: this.config.neisAuto.useNugaForAi !== false,
      datasets: mergedDs,
      nugaArchive: mergedArchive,
      neisGroups: Object.assign({}, this.config.neisAuto.neisGroups || {}),
      aiConfig: deepClone(shared.aiConfig),
      geminiApiKey: shared.geminiApiKey || '',
      geminiModel: shared.geminiModel || 'auto',
    };
  }

  updateNeisAutoState(patch) {
    const cur = this.config.neisAuto || deepClone(DEFAULT_NEIS_AUTO_STATE);
    const p = patch || {};
    const sharedPatch = {};
    if (p.aiConfig) sharedPatch.aiConfig = p.aiConfig;
    if (p.geminiApiKey !== undefined) sharedPatch.geminiApiKey = p.geminiApiKey;
    if (p.geminiModel !== undefined) sharedPatch.geminiModel = p.geminiModel;
    if (Object.keys(sharedPatch).length > 0) {
      this.updateDocMakerState(sharedPatch);
    }

    const next = { ...cur };
    if (p.activeMode !== undefined) next.activeMode = p.activeMode;
    if (p.creativeSubArea !== undefined) next.creativeSubArea = p.creativeSubArea;
    if (p.behaviorMaxBytes !== undefined) next.behaviorMaxBytes = Number(p.behaviorMaxBytes) === 1500 ? 1500 : 900;
    if (p.subjectName !== undefined) next.subjectName = String(p.subjectName || '');
    if (p.fillStrategy !== undefined) next.fillStrategy = p.fillStrategy;
    if (p.useNugaForAi !== undefined) next.useNugaForAi = Boolean(p.useNugaForAi);
    if (p.delayMs !== undefined) next.delayMs = Math.max(150, Math.min(2000, Number(p.delayMs) || 320));
    if (p.datasets && typeof p.datasets === 'object') {
      next.datasets = Object.assign({}, deepClone(DEFAULT_NEIS_AUTO_STATE.datasets), cur.datasets || {}, p.datasets);
    }
    if (p.nugaArchive && typeof p.nugaArchive === 'object') {
      next.nugaArchive = Object.assign({}, deepClone(DEFAULT_NEIS_AUTO_STATE.nugaArchive), cur.nugaArchive || {}, p.nugaArchive);
    }
    if (p.neisGroups && typeof p.neisGroups === 'object') {
      next.neisGroups = Object.assign({}, cur.neisGroups || {}, p.neisGroups);
    }

    this.config.neisAuto = next;
    this.save();
    return this.getNeisAutoState();
  }

  resetDefaults() {
    this.config = deepClone(DEFAULT_CONFIG);
    this.save();
    return this.config;
  }
}

module.exports = { ConfigStore };
