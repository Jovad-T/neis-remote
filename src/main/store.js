const fs = require('fs');
const path = require('path');
const { DEFAULT_CONFIG } = require('../data/defaults');
const { DEFAULT_DOC_MAKER_STATE } = require('../data/docMakerDefaults');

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
        return {
          ...def,
          label: refreshLabel ? def.label : (b.label || def.label),
          enabled: b.enabled !== false,
          menuId: b.menuId || def.menuId || '',
          menuPath: (!refreshPath && Array.isArray(b.menuPath) && b.menuPath.length > 0) ? b.menuPath : (def.menuPath || []),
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
    } else if (saved[key] !== undefined) {
      result[key] = saved[key];
    }
  }
  if (!result.docMaker) {
    result.docMaker = deepClone(DEFAULT_DOC_MAKER_STATE);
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
    return this.config.docMaker;
  }

  updateDocMakerState(patch) {
    const cur = this.getDocMakerState();
    const next = {
      ...cur,
      ...(patch || {}),
      profile: Object.assign({}, cur.profile || DEFAULT_DOC_MAKER_STATE.profile, (patch && patch.profile) || {}),
    };
    if (patch && Array.isArray(patch.savedTemplates)) next.savedTemplates = patch.savedTemplates;
    if (patch && Array.isArray(patch.recentDocs)) next.recentDocs = patch.recentDocs.slice(0, 20);
    this.config.docMaker = next;
    this.save();
    return this.config.docMaker;
  }

  resetDefaults() {
    this.config = deepClone(DEFAULT_CONFIG);
    this.save();
    return this.config;
  }
}

module.exports = { ConfigStore };
