/* global noticeMakerApi */

(() => {
  const api = window.noticeMakerApi;

  let persisted = {
    paperStyle: 'classic',
    senderSuffix: '장',
    showStampHint: true,
    noticeSeq: 142,
    schoolTemplate: {
      motto: '',
      accentColor: '#1e3a8a',
      footerInfo: '',
      alwaysApplyHeader: false,
      bannerImagePath: '',
      bannerFileName: '',
      bannerDataUrl: '',
      logoImagePath: '',
      logoFileName: '',
      logoDataUrl: '',
      attachedFilePath: '',
      attachedFileName: '',
      attachedFileExt: '',
      attachedFileExists: false,
      hasPlaceholders: false,
      foundPlaceholders: [],
    },
    savedTemplates: [],
    recentNotices: [],
    profile: {
      schoolName: '○○고등학교',
      department: '교무기획부',
      authorRole: '교사',
      authorName: '',
      phone: '',
      email: '',
      address: '',
    },
    geminiApiKey: '',
    geminiModel: 'auto',
  };

  let noticeTypes = [];
  let slipModes = [];
  let seasonalGreetings = [];
  let presets = {};

  let activeType = 'general';
  let toastTimer = null;

  const forms = {
    general: createEmptyForm('general'),
    consent: createEmptyForm('consent'),
    survey: createEmptyForm('survey'),
    privacy: createEmptyForm('privacy'),
    payment: createEmptyForm('payment'),
  };

  const $ = (id) => document.getElementById(id);

  function createEmptyForm(type) {
    const base = {
      noticeNo: `제 ${new Date().getFullYear()}-142호`,
      title: '',
      target: '전교생 학부모님',
      greeting: '',
      intro: '',
      body: '',
      closing: '',
      slipMode: type === 'consent' ? 'apply' : type === 'privacy' ? 'consent' : type === 'survey' ? 'survey' : 'none',
      slipTitle: '',
      slipDeadline: '',
      slipSubmitTo: '담임교사',
      slipNote: '',
    };
    if (type === 'survey') {
      base.onlineLink = '';
      base.questions = [{ q: '', opts: '예 / 아니오' }];
    }
    if (type === 'privacy') {
      base.purpose = '';
      base.items = '';
      base.retention = '';
      base.thirdParty = '해당 없음';
      base.refusalNotice = '귀하는 개인정보 수집·이용에 대한 동의를 거부할 권리가 있습니다.';
    }
    if (type === 'payment') {
      base.items = [{ name: '', unit: '1인', qty: 1, unitPrice: 0, note: '' }];
      base.dueDate = '';
      base.payMethod = '스쿨뱅킹(CMS) 자동이체';
      base.supportNote = '';
      base.refundNote = '';
    }
    return base;
  }

  function showToast(msg, type = 'info') {
    const el = $('nmToast');
    if (!el) return;
    el.textContent = msg;
    el.className = `nm-toast ${type}`;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatDateDot() {
    const d = new Date();
    return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
  }

  function formatDateKorean() {
    const d = new Date();
    return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
  }

  function getSchoolName() {
    return (persisted.profile && persisted.profile.schoolName) || '○○고등학교';
  }

  function getSenderTitle() {
    const school = getSchoolName().trim();
    const suffix = (persisted.senderSuffix !== undefined ? persisted.senderSuffix : '장').trim();
    if (!suffix) return school;
    return school.endsWith(suffix) ? school : `${school}${suffix}`;
  }

  function getDeptContact() {
    const p = persisted.profile || {};
    return [p.department, p.phone].filter(Boolean).join(' · ') || '담당부서';
  }

  function getRecommendedGreeting() {
    const month = new Date().getMonth() + 1;
    return seasonalGreetings.find((g) => Array.isArray(g.months) && g.months.includes(month)) || seasonalGreetings[0] || { tag: '기본 인사말', text: '학부모님, 안녕하십니까? 가정에 건강과 평안이 가득하시기를 기원합니다.' };
  }

  function calcPaymentTotal(data) {
    const items = Array.isArray(data.items) ? data.items : [];
    return items.reduce((sum, it) => sum + Math.round((Math.max(0, Number(it.qty) || 0)) * (Math.max(0, Number(it.unitPrice) || 0))), 0);
  }

  // ==================== 오프라인 자유 메모 → 가정통신문(□ / ○) 자동 정리 ====================
  function formatNoticeBodyOffline(rawText) {
    const lines = String(rawText || '').split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim().length > 0);
    if (lines.length === 0) return '';

    const isMajorKey = (t) => /^(일시|기간|장소|대상|인원|이동\s*수단|준비물|참가비|수강료|안전\s*대책|세부\s*일정|주요\s*내용|신청\s*방법|참여\s*방법|조사\s*기간|조사\s*대상|운영\s*기간|개설\s*강좌|유의\s*사항|안내\s*사항|문의|참고|방학\s*기간|개학일|고사\s*기간|등교)\s*[:：]?/i.test(t);

    const out = [];
    for (const raw of lines) {
      const t = raw.trim();
      if (/^[□■【]/.test(t)) {
        out.push(t.replace(/^■\s*/, '□ '));
      } else if (/^(?:○|◦|[-*·•])\s*/.test(t)) {
        const clean = t.replace(/^(?:○|◦|[-*·•])\s*/, '').trim();
        out.push(`  ○ ${polishWarmLine(clean)}`);
      } else if (/^\d+\.\s+/.test(t)) {
        const clean = t.replace(/^\d+\.\s+/, '').trim();
        out.push(`□ ${polishWarmLine(clean)}`);
      } else if (isMajorKey(t)) {
        out.push(`□ ${polishWarmLine(t)}`);
      } else {
        out.push(out.length > 0 ? `  ○ ${polishWarmLine(t)}` : `□ ${polishWarmLine(t)}`);
      }
    }
    return out.join('\n');
  }

  function polishWarmLine(line) {
    let s = String(line || '').trim();
    s = s.replace(/바람\.?$/, '바랍니다.');
    s = s.replace(/참석\s*요망\.?$/, '많은 참석 부탁드립니다.');
    s = s.replace(/제출\s*요망\.?$/, '기한 내 제출해 주시기 바랍니다.');
    s = s.replace(/실시함\.?$/, '실시합니다.');
    s = s.replace(/운영함\.?$/, '운영합니다.');
    s = s.replace(/예정임\.?$/, '예정입니다.');
    return s;
  }

  // ==================== 유형별 구조화 본문(표) 빌더 ====================
  function buildStructuredTableModel(type, d) {
    if (type === 'survey') {
      const qs = (d.questions || []).filter((q) => (q.q || '').trim());
      if (qs.length === 0) return null;
      return {
        headers: ['번호', '설문 문항', '응답 선택지'],
        colWidths: [900, 5060, 3400],
        alignments: ['center', 'left', 'left'],
        rows: qs.map((item, i) => [String(i + 1), item.q, item.opts || '자유 기재']),
      };
    }
    if (type === 'privacy') {
      return {
        headers: ['구분', '개인정보 수집 · 이용 · 제공 안내 내용'],
        colWidths: [2100, 7260],
        alignments: ['center', 'left'],
        rows: [
          { __kv: true, cells: ['수집·이용 목적', d.purpose || '학교 교육활동 운영 및 안내'] },
          { __kv: true, cells: ['수집 항목', d.items || '학생 성명, 학년·반, 연락처 등'] },
          { __kv: true, cells: ['보유·이용 기간', d.retention || '목적 달성 및 학년도 종료 후 즉시 파기'] },
          { __kv: true, cells: ['제3자 제공', d.thirdParty || '해당 없음'] },
          { __kv: true, cells: ['동의 거부 권리', d.refusalNotice || '동의를 거부할 권리가 있습니다.'] },
        ],
      };
    }
    if (type === 'payment') {
      const items = (d.items || []).filter((it) => (it.name || '').trim());
      const total = calcPaymentTotal(d);
      const rows = items.map((it, idx) => {
        const qty = Math.max(0, Number(it.qty) || 0);
        const unitPrice = Math.max(0, Number(it.unitPrice) || 0);
        const amt = Math.round(qty * unitPrice);
        return [
          String(idx + 1),
          it.name,
          `${qty} ${it.unit || '1인'}`,
          `${unitPrice.toLocaleString('ko-KR')}원`,
          `${amt.toLocaleString('ko-KR')}원`,
          it.note || '',
        ];
      });
      rows.push({
        __total: true,
        cells: ['합계', '1인당 수익자부담 납부 총액', '', '', `${total.toLocaleString('ko-KR')}원`, '스쿨뱅킹 출금'],
      });
      return {
        headers: ['연번', '항목명', '수량/단위', '단가', '금액', '비고'],
        colWidths: [720, 2900, 1140, 1300, 1450, 1850],
        alignments: ['center', 'left', 'center', 'right', 'right', 'left'],
        rows,
      };
    }
    return null;
  }

  function buildEffectiveBodyLines(type, d) {
    const lines = [];
    if (d.body && d.body.trim()) {
      lines.push(...d.body.split(/\r?\n/));
    }
    if (type === 'survey' && d.onlineLink && d.onlineLink.trim()) {
      lines.push(`□ 온라인 응답 안내: ${d.onlineLink.trim()}`);
    }
    if (type === 'payment') {
      const total = calcPaymentTotal(d);
      lines.push(`□ 1인당 납부 총액: ${total.toLocaleString('ko-KR')}원 (세부 내역 아래 표 참조)`);
      if (d.dueDate) lines.push(`□ 이체(납부) 일정: ${d.dueDate}`);
      if (d.payMethod) lines.push(`□ 납부 방법: ${d.payMethod}`);
      if (d.supportNote) lines.push(`□ 교육비 지원 안내: ${d.supportNote}`);
      if (d.refundNote) lines.push(`□ 환불 규정 안내: ${d.refundNote}`);
    }
    return lines;
  }

  // ==================== UI 렌더링: 레일, 프리셋, 작성 폼 ====================
  function renderRail() {
    const nav = $('noticeTypeTabs');
    nav.innerHTML = '';
    noticeTypes.forEach((t) => {
      const btn = document.createElement('button');
      btn.className = `nm-tab-btn${t.id === activeType ? ' active' : ''}`;
      btn.title = `${t.name} — ${t.desc}`;
      btn.innerHTML = `<span class="tab-ico">${t.icon}</span><span class="tab-lbl">${escHtml(t.shortName)}</span>`;
      btn.addEventListener('click', () => {
        activeType = t.id;
        renderRail();
        renderModeSection();
        renderForm();
        renderPaper();
      });
      nav.appendChild(btn);
    });
  }

  function getSchoolTemplate() {
    return (persisted && persisted.schoolTemplate) || {};
  }

  function hasAnySchoolTemplate() {
    const t = getSchoolTemplate();
    return Boolean(t.bannerDataUrl || t.logoDataUrl || t.motto || t.footerInfo || t.attachedFileExists);
  }

  function renderHeaderStatus() {
    const school = getSchoolName();
    const tpl = getSchoolTemplate();
    $('drawerSchoolTag').textContent = school;
    $('savedCountBadge').textContent = String((persisted.savedTemplates || []).length);

    const hasKey = Boolean((persisted.geminiApiKey || '').trim());
    const dot = $('aiStatusDot');
    if (dot) dot.classList.toggle('on', hasKey);

    const tplDot = $('schoolTplDot');
    if (tplDot) tplDot.classList.toggle('on', hasAnySchoolTemplate());

    const pill = $('chatStatusPill');
    if (pill) pill.textContent = hasKey ? 'AI 연결' : '빠른수정';

    const bannerText = $('chatApiBannerText');
    const bannerBtn = $('btnChatOpenAi');
    if (bannerText) {
      bannerText.textContent = hasKey
        ? `✨ Gemini AI(${persisted.geminiModel === 'auto' ? '최신 자동' : persisted.geminiModel}) 연결됨 — 자유 수정 & 다국어 요약 가능`
        : '⚡ 기본 빠른 수정은 키 없이 즉시 동작 · 자유 대화 AI·다국어 요약은 Gemini API 연결';
    }
    if (bannerBtn) bannerBtn.textContent = hasKey ? '⚙ AI 설정' : '🔑 API 키';

    document.querySelectorAll('#paperStyleSwitcher .sp-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.style === (persisted.paperStyle || 'classic'));
    });

    const sheet = $('noticeSheet');
    if (sheet) {
      sheet.className = `notice-sheet style-${persisted.paperStyle || 'classic'}`;
      sheet.style.setProperty('--school-accent', tpl.accentColor || '#1e3a8a');
    }

    // 첨부된 원본 양식(.hwp/.hwpx/.docx) 바로 열기 / 자동 채우기 버튼 표시
    const openBtn = $('btnOpenAttachedTpl');
    const fillBtn = $('btnFillAttachedTpl');
    if (openBtn) {
      openBtn.classList.toggle('hidden', !tpl.attachedFileExists);
      if (tpl.attachedFileName) {
        openBtn.title = `첨부한 '${tpl.attachedFileName}' 열기 + 본문 자동 복사 (Ctrl+V)`;
      }
    }
    const canFill = Boolean(tpl.attachedFileExists && (tpl.attachedFileExt === '.hwpx' || tpl.attachedFileExt === '.docx'));
    if (fillBtn) {
      fillBtn.classList.toggle('hidden', !canFill);
      if (tpl.hasPlaceholders) {
        fillBtn.title = `'${tpl.attachedFileName}' 안의 {{${(tpl.foundPlaceholders || []).join('}}, {{')}}} 태그를 자동 채워 저장`;
      }
    }
  }

  function renderModeSection() {
    const meta = noticeTypes.find((t) => t.id === activeType) || noticeTypes[0];
    if (meta) {
      $('activeModeBadge').textContent = `${meta.name} 스튜디오`;
      $('activeModeDesc').textContent = meta.desc;
    }

    const ctaMap = {
      general: '⚡ 가정통신문 서식(□ · ○)으로 초안 완성',
      consent: '⚡ 안내문 + 참가 신청서(절취선 ✂) 초안 완성',
      survey: '⚡ 설문 안내문 + 문항 회신서 미리보기 반영',
      privacy: '⚡ 법정 개인정보 고지표 + 동의서 반영',
      payment: '⚡ 스쿨뱅킹 납부 총액 계산 및 안내문 반영',
    };
    $('btnGenerateDraft').textContent = ctaMap[activeType] || ctaMap.general;

    const chips = $('presetChips');
    chips.innerHTML = '';
    (presets[activeType] || []).forEach((p) => {
      const btn = document.createElement('button');
      btn.className = 'nm-chip';
      btn.textContent = p.name;
      btn.addEventListener('click', () => {
        applyPreset(activeType, p);
        showToast(`'${p.name}' 프리셋을 불러왔습니다!`, 'success');
      });
      chips.appendChild(btn);
    });
  }

  function applyPreset(type, preset) {
    const empty = createEmptyForm(type);
    const cloned = JSON.parse(JSON.stringify(preset));
    forms[type] = { ...empty, ...cloned };
    if (!forms[type].greeting) {
      forms[type].greeting = getRecommendedGreeting().text;
    }
    if (type === activeType) {
      renderForm();
      renderPaper();
    }
  }

  function bindField(el, obj, key, onChange) {
    if (!el) return;
    el.addEventListener('input', () => {
      obj[key] = el.value;
      renderPaper();
      if (onChange) onChange();
    });
  }

  function renderSlipSubcard(d) {
    const optsHtml = slipModes
      .map((m) => `<option value="${m.id}"${d.slipMode === m.id ? ' selected' : ''}>${escHtml(m.name)}</option>`)
      .join('');
    const showDetails = d.slipMode && d.slipMode !== 'none';
    return `
      <div class="nm-subcard">
        <div class="nm-subcard-head">
          <span>✂ 절취선 · 회신서 설정</span>
          <select id="fSlipMode" class="nm-dyn-input" style="width:auto;font-weight:700;">${optsHtml}</select>
        </div>
        ${showDetails ? `
          <label class="nm-field"><span>회신서 제목</span><input type="text" id="fSlipTitle" class="nm-input" value="${escHtml(d.slipTitle)}" placeholder="예: 현장체험학습 참가 신청서" /></label>
          <div class="nm-grid-2">
            <label class="nm-field"><span>제출 마감일</span><input type="text" id="fSlipDeadline" class="nm-input" value="${escHtml(d.slipDeadline)}" placeholder="예: 2026. 12. 18.(금)" /></label>
            <label class="nm-field"><span>제출처</span><input type="text" id="fSlipSubmitTo" class="nm-input" value="${escHtml(d.slipSubmitTo)}" placeholder="예: 담임교사" /></label>
          </div>
          <label class="nm-field"><span>회신서 안내/비고</span><input type="text" id="fSlipNote" class="nm-input" value="${escHtml(d.slipNote)}" placeholder="예: 알레르기·건강 특이사항 기재" /></label>
        ` : ''}
      </div>
    `;
  }

  function renderForm() {
    const wrap = $('formContainer');
    const d = forms[activeType];

    const commonTop = `
      <div class="nm-grid-2">
        <label class="nm-field"><span>발행번호</span><input type="text" id="fNoticeNo" class="nm-input" value="${escHtml(d.noticeNo)}" placeholder="제 2026-142호" /></label>
        <label class="nm-field"><span>수신 대상</span><input type="text" id="fTarget" class="nm-input" value="${escHtml(d.target)}" placeholder="전교생 학부모님" /></label>
      </div>
      <label class="nm-field"><span>가정통신문 제목</span><input type="text" id="fTitle" class="nm-input" value="${escHtml(d.title)}" placeholder="예: 2026학년도 겨울방학 생활 안내" /></label>
      <label class="nm-field">
        <span>계절 인사말</span>
        <textarea id="fGreeting" class="nm-textarea" rows="2" placeholder="좌측 상단 [🌸 인사말]에서 월별 인사말을 바로 골라 넣을 수 있습니다.">${escHtml(d.greeting)}</textarea>
      </label>
      <label class="nm-field">
        <span>도입 문단 (취지 안내)</span>
        <textarea id="fIntro" class="nm-textarea" rows="2" placeholder="안내 취지를 1~2문장으로 적어주세요.">${escHtml(d.intro)}</textarea>
      </label>
    `;

    let middleHtml = '';
    if (activeType === 'general' || activeType === 'consent') {
      middleHtml = `
        <label class="nm-field">
          <span>핵심 안내 내용 (자유 메모 입력 후 아래 버튼 클릭 → □/○ 자동 정리)</span>
          <textarea id="fBody" class="nm-textarea tall" placeholder="예:&#10;일시: 2026. 12. 22.(화) 09:00 ~ 16:00&#10;장소: 부산현대미술관&#10;준비물&#10;- 편한 복장 및 운동화&#10;- 개인 물병">${escHtml(d.body)}</textarea>
        </label>
      `;
    } else if (activeType === 'survey') {
      const rowsHtml = (d.questions || []).map((q, idx) => `
        <tr>
          <td style="width:24px;text-align:center;font-weight:800;color:#64748b;">${idx + 1}</td>
          <td><input type="text" class="nm-dyn-input q-text" data-idx="${idx}" value="${escHtml(q.q)}" placeholder="설문 문항 내용" /></td>
          <td style="width:36%;"><input type="text" class="nm-dyn-input q-opts" data-idx="${idx}" value="${escHtml(q.opts)}" placeholder="예 / 아니오" /></td>
          <td style="width:26px;"><button type="button" class="nm-row-del q-del" data-idx="${idx}">✕</button></td>
        </tr>
      `).join('');
      middleHtml = `
        <label class="nm-field">
          <span>조사 개요 안내</span>
          <textarea id="fBody" class="nm-textarea" rows="3" placeholder="□ 조사 기간 / □ 조사 대상 / □ 참여 방법">${escHtml(d.body)}</textarea>
        </label>
        <label class="nm-field"><span>온라인 설문 링크 / 안내 (선택)</span><input type="text" id="fOnlineLink" class="nm-input" value="${escHtml(d.onlineLink)}" placeholder="예: https://forms.gle/... 또는 학교알리미 앱 응답" /></label>
        <div class="nm-subcard">
          <div class="nm-subcard-head">
            <span>📋 설문 문항 (선택지는 / 로 구분)</span>
            <button type="button" class="ghost-mini" id="btnAddQuestion">+ 문항 추가</button>
          </div>
          <table class="nm-dyn-table">
            <thead><tr><th>#</th><th>문항</th><th>선택지 (/ 구분)</th><th></th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `;
    } else if (activeType === 'privacy') {
      middleHtml = `
        <div class="nm-subcard">
          <div class="nm-subcard-head"><span>🔒 개인정보 보호법 필수 고지 4요소</span></div>
          <label class="nm-field"><span>1. 수집·이용 목적</span><input type="text" id="fPurpose" class="nm-input" value="${escHtml(d.purpose)}" /></label>
          <label class="nm-field"><span>2. 수집 항목</span><input type="text" id="fItems" class="nm-input" value="${escHtml(d.items)}" /></label>
          <label class="nm-field"><span>3. 보유 및 이용 기간</span><input type="text" id="fRetention" class="nm-input" value="${escHtml(d.retention)}" /></label>
          <label class="nm-field"><span>4. 제3자 제공 사항 (없으면 '해당 없음')</span><input type="text" id="fThirdParty" class="nm-input" value="${escHtml(d.thirdParty)}" /></label>
          <label class="nm-field"><span>5. 동의 거부 권리 및 불이익 안내</span><textarea id="fRefusal" class="nm-textarea" rows="2">${escHtml(d.refusalNotice)}</textarea></label>
        </div>
      `;
    } else if (activeType === 'payment') {
      const total = calcPaymentTotal(d);
      const rowsHtml = (d.items || []).map((it, idx) => `
        <tr>
          <td><input type="text" class="nm-dyn-input p-name" data-idx="${idx}" value="${escHtml(it.name)}" placeholder="항목명" /></td>
          <td style="width:52px;"><input type="number" class="nm-dyn-input num p-qty" data-idx="${idx}" value="${Number(it.qty) || 0}" min="0" /></td>
          <td style="width:82px;"><input type="number" class="nm-dyn-input num p-price" data-idx="${idx}" value="${Number(it.unitPrice) || 0}" min="0" step="100" /></td>
          <td style="width:28%;"><input type="text" class="nm-dyn-input p-note" data-idx="${idx}" value="${escHtml(it.note)}" placeholder="비고" /></td>
          <td style="width:26px;"><button type="button" class="nm-row-del p-del" data-idx="${idx}">✕</button></td>
        </tr>
      `).join('');
      middleHtml = `
        <div class="nm-subcard">
          <div class="nm-subcard-head">
            <span>💳 수익자부담 경비 산출 내역</span>
            <button type="button" class="ghost-mini" id="btnAddPayItem">+ 항목 추가</button>
          </div>
          <table class="nm-dyn-table">
            <thead><tr><th>항목명</th><th>수량</th><th>단가(원)</th><th>비고</th><th></th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
          <div class="nm-total-pill">
            <span>1인당 납부 총액</span>
            <strong id="paymentTotalText">${total.toLocaleString('ko-KR')}원</strong>
          </div>
        </div>
        <div class="nm-grid-2">
          <label class="nm-field"><span>이체(출금) 일정</span><input type="text" id="fDueDate" class="nm-input" value="${escHtml(d.dueDate)}" placeholder="예: 2026. 12. 18.(금)" /></label>
          <label class="nm-field"><span>납부 방법</span><input type="text" id="fPayMethod" class="nm-input" value="${escHtml(d.payMethod)}" /></label>
        </div>
        <label class="nm-field"><span>교육비 지원 대상자 안내</span><textarea id="fSupportNote" class="nm-textarea" rows="2">${escHtml(d.supportNote)}</textarea></label>
        <label class="nm-field"><span>환불 규정 안내</span><textarea id="fRefundNote" class="nm-textarea" rows="2">${escHtml(d.refundNote)}</textarea></label>
      `;
    }

    const commonBottom = `
      <label class="nm-field"><span>맺음말</span><input type="text" id="fClosing" class="nm-input" value="${escHtml(d.closing)}" placeholder="예: 가정에 건강과 행복이 가득하시기를 기원합니다." /></label>
      ${renderSlipSubcard(d)}
    `;

    wrap.innerHTML = commonTop + middleHtml + commonBottom;

    // 이벤트 바인딩
    bindField($('fNoticeNo'), d, 'noticeNo');
    bindField($('fTarget'), d, 'target');
    bindField($('fTitle'), d, 'title');
    bindField($('fGreeting'), d, 'greeting');
    bindField($('fIntro'), d, 'intro');
    bindField($('fBody'), d, 'body');
    bindField($('fClosing'), d, 'closing');

    if (activeType === 'survey') {
      bindField($('fOnlineLink'), d, 'onlineLink');
      $('btnAddQuestion').addEventListener('click', () => {
        d.questions.push({ q: '', opts: '매우 그렇다 / 그렇다 / 보통 / 아니다' });
        renderForm();
        renderPaper();
      });
      wrap.querySelectorAll('.q-text').forEach((el) => el.addEventListener('input', () => {
        d.questions[Number(el.dataset.idx)].q = el.value;
        renderPaper();
      }));
      wrap.querySelectorAll('.q-opts').forEach((el) => el.addEventListener('input', () => {
        d.questions[Number(el.dataset.idx)].opts = el.value;
        renderPaper();
      }));
      wrap.querySelectorAll('.q-del').forEach((el) => el.addEventListener('click', () => {
        d.questions.splice(Number(el.dataset.idx), 1);
        if (d.questions.length === 0) d.questions.push({ q: '', opts: '예 / 아니오' });
        renderForm();
        renderPaper();
      }));
    }

    if (activeType === 'privacy') {
      bindField($('fPurpose'), d, 'purpose');
      bindField($('fItems'), d, 'items');
      bindField($('fRetention'), d, 'retention');
      bindField($('fThirdParty'), d, 'thirdParty');
      bindField($('fRefusal'), d, 'refusalNotice');
    }

    if (activeType === 'payment') {
      bindField($('fDueDate'), d, 'dueDate');
      bindField($('fPayMethod'), d, 'payMethod');
      bindField($('fSupportNote'), d, 'supportNote');
      bindField($('fRefundNote'), d, 'refundNote');
      const refreshPayTotal = () => {
        const el = $('paymentTotalText');
        if (el) el.textContent = `${calcPaymentTotal(d).toLocaleString('ko-KR')}원`;
      };
      $('btnAddPayItem').addEventListener('click', () => {
        d.items.push({ name: '', unit: '1인', qty: 1, unitPrice: 0, note: '' });
        renderForm();
        renderPaper();
      });
      wrap.querySelectorAll('.p-name').forEach((el) => el.addEventListener('input', () => {
        d.items[Number(el.dataset.idx)].name = el.value;
        renderPaper();
      }));
      wrap.querySelectorAll('.p-qty').forEach((el) => el.addEventListener('input', () => {
        d.items[Number(el.dataset.idx)].qty = Number(el.value) || 0;
        refreshPayTotal();
        renderPaper();
      }));
      wrap.querySelectorAll('.p-price').forEach((el) => el.addEventListener('input', () => {
        d.items[Number(el.dataset.idx)].unitPrice = Number(el.value) || 0;
        refreshPayTotal();
        renderPaper();
      }));
      wrap.querySelectorAll('.p-note').forEach((el) => el.addEventListener('input', () => {
        d.items[Number(el.dataset.idx)].note = el.value;
        renderPaper();
      }));
      wrap.querySelectorAll('.p-del').forEach((el) => el.addEventListener('click', () => {
        d.items.splice(Number(el.dataset.idx), 1);
        if (d.items.length === 0) d.items.push({ name: '', unit: '1인', qty: 1, unitPrice: 0, note: '' });
        renderForm();
        renderPaper();
      }));
    }

    // 회신서 바인딩
    const slipSel = $('fSlipMode');
    if (slipSel) {
      slipSel.addEventListener('change', () => {
        d.slipMode = slipSel.value;
        if (d.slipMode !== 'none' && !d.slipTitle) {
          const suffixMap = { apply: '참가 신청서', consent: '동의서', consult: '상담 희망서', survey: '설문 회신서' };
          d.slipTitle = `${(d.title || '가정통신문').replace(/안내$/, '').trim()} ${suffixMap[d.slipMode] || '회신서'}`;
        }
        renderForm();
        renderPaper();
      });
    }
    bindField($('fSlipTitle'), d, 'slipTitle');
    bindField($('fSlipDeadline'), d, 'slipDeadline');
    bindField($('fSlipSubmitTo'), d, 'slipSubmitTo');
    bindField($('fSlipNote'), d, 'slipNote');
  }

  // ==================== 우측 A4 용지 라이브 렌더링 ====================
  function renderSlipHtml(d, senderTitle) {
    if (!d.slipMode || d.slipMode === 'none') return '';
    const slipTitle = d.slipTitle || `${d.title || '가정통신문'} 회신서`;
    const metaInfo = [
      d.slipDeadline ? `제출 기한: ${d.slipDeadline}까지` : '',
      d.slipSubmitTo ? `제출처: ${d.slipSubmitTo}` : '',
    ].filter(Boolean).join('  |  ');

    const rows = [
      `<tr><th style="width:120px;">학생 정보</th><td>( &nbsp;&nbsp;&nbsp; )학년 &nbsp;( &nbsp;&nbsp;&nbsp; )반 &nbsp;( &nbsp;&nbsp;&nbsp; )번 &nbsp;&nbsp; 성명: ________________</td></tr>`,
    ];

    if (d.slipMode === 'apply') {
      rows.push('<tr><th>참가 여부</th><td>□ 참가합니다 &nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; □ 참가하지 않습니다 (사유: ________________)</td></tr>');
      rows.push(`<tr><th>비고 / 특이사항</th><td>${escHtml(d.slipNote || '건강상 특이사항·알레르기·희망 강좌 등 기재')}</td></tr>`);
    } else if (d.slipMode === 'consent') {
      rows.push('<tr><th>동의 여부</th><td>위 내용을 충분히 이해하였으며 수집·이용(제공)에 &nbsp;&nbsp; <strong>□ 동의함</strong> &nbsp;&nbsp; <strong>□ 동의하지 않음</strong></td></tr>');
      if (d.slipNote) rows.push(`<tr><th>안내 사항</th><td>${escHtml(d.slipNote)}</td></tr>`);
    } else if (d.slipMode === 'consult') {
      rows.push('<tr><th>상담 방법</th><td>□ 대면(방문) 상담 &nbsp;&nbsp; □ 전화 상담 &nbsp;&nbsp; □ 온라인 상담 &nbsp;&nbsp; □ 미희망</td></tr>');
      rows.push('<tr><th>희망 일시</th><td>1지망: &nbsp;&nbsp;월 &nbsp;&nbsp;일 ( &nbsp;:&nbsp; ) &nbsp;&nbsp;/&nbsp;&nbsp; 2지망: &nbsp;&nbsp;월 &nbsp;&nbsp;일 ( &nbsp;:&nbsp; )</td></tr>');
      rows.push('<tr><th>상담 내용</th><td>(희망 상담 내용을 간단히 적어 주세요) &nbsp; 연락처: 010-____-____</td></tr>');
    } else if (d.slipMode === 'survey') {
      (d.questions || []).filter((q) => (q.q || '').trim()).forEach((item, idx) => {
        const opts = String(item.opts || '').split(/\s*\/\s*/).filter(Boolean).map((o) => `□ ${escHtml(o)}`).join('&nbsp;&nbsp;&nbsp;');
        rows.push(`<tr><th>문항 ${idx + 1}</th><td><div>${escHtml(item.q)}</div><div style="margin-top:3px;color:#334155;">${opts || '답변: ___________________________'}</div></td></tr>`);
      });
    }

    rows.push('<tr><th>보호자 확인</th><td>보호자 성명: ________________ (서명 또는 인) &nbsp;&nbsp;/&nbsp;&nbsp; 연락처: ________________</td></tr>');

    return `
      <div class="cut-line">✂ &nbsp;자 르 는 선 &nbsp;✂</div>
      <div class="slip-title">${escHtml(slipTitle)}</div>
      ${metaInfo ? `<div class="slip-submeta">${escHtml(metaInfo)}</div>` : ''}
      <table class="paper-table"><tbody>${rows.join('')}</tbody></table>
      <div class="slip-to">${escHtml(senderTitle)} 귀하</div>
    `;
  }

  function renderPaper(skipEditableEl = null) {
    const d = forms[activeType];
    const school = getSchoolName();
    const senderTitle = getSenderTitle();
    const tpl = getSchoolTemplate();
    const applySchoolBrand = (persisted.paperStyle === 'school') || Boolean(tpl.alwaysApplyHeader);

    // 학교 고유 상단 배너 이미지 / 교표 / 슬로건 / 하단 푸터 반영
    const customBannerWrap = $('sheetCustomBannerWrap');
    const customBannerImg = $('sheetCustomBannerImg');
    const defaultBanner = $('sheetBanner');
    const useBannerImg = applySchoolBrand && Boolean(tpl.bannerDataUrl);

    if (useBannerImg) {
      customBannerImg.src = tpl.bannerDataUrl;
      customBannerWrap.classList.remove('hidden');
      defaultBanner.classList.add('hidden');
    } else {
      customBannerWrap.classList.add('hidden');
      defaultBanner.classList.remove('hidden');
    }

    const mottoEl = $('sheetMotto');
    if (applySchoolBrand && tpl.motto && !useBannerImg) {
      mottoEl.textContent = tpl.motto;
      mottoEl.classList.remove('hidden');
    } else {
      mottoEl.classList.add('hidden');
    }

    const logoImg = $('sheetLogoImg');
    if (applySchoolBrand && tpl.logoDataUrl && !useBannerImg) {
      logoImg.src = tpl.logoDataUrl;
      logoImg.classList.remove('hidden');
    } else {
      logoImg.classList.add('hidden');
    }

    const footerEl = $('sheetSchoolFooter');
    if (applySchoolBrand && tpl.footerInfo) {
      footerEl.textContent = tpl.footerInfo;
      footerEl.classList.remove('hidden');
    } else {
      footerEl.classList.add('hidden');
    }

    $('sheetSchoolBanner').textContent = school;
    $('sheetNoticeNo').textContent = d.noticeNo || `제 ${new Date().getFullYear()}-  호`;
    $('sheetTarget').textContent = d.target || '전교생 학부모님';
    $('sheetDeptContact').textContent = getDeptContact();
    $('sheetIssueDateTop').textContent = formatDateDot();
    $('sheetIssueDateBottom').textContent = formatDateKorean();
    $('sheetSenderTitle').textContent = senderTitle;
    $('sheetStampHint').classList.toggle('hidden', !persisted.showStampHint);

    if (skipEditableEl !== 'paperTitle') $('paperTitle').textContent = d.title || '';
    if (skipEditableEl !== 'paperGreeting') $('paperGreeting').textContent = d.greeting || '';
    if (skipEditableEl !== 'paperIntro') $('paperIntro').textContent = d.intro || '';

    if (skipEditableEl !== 'paperBody') {
      $('paperBody').textContent = d.body || '';
    }
    const hidePlainBody = (activeType === 'privacy' || activeType === 'payment') && !(d.body || '').trim();
    $('paperBody').classList.toggle('hidden', hidePlainBody);

    if (skipEditableEl !== 'paperClosing') $('paperClosing').textContent = d.closing || '';

    // 구조화 표 + 유형별 자동 안내 블록 렌더링
    const tblWrap = $('paperDynamicTableWrap');
    const tblModel = buildStructuredTableModel(activeType, d);
    let extraMetaHtml = '';
    if (activeType === 'survey' && d.onlineLink && d.onlineLink.trim()) {
      extraMetaHtml += `<div style="margin:6px 0 8px;font-size:12.5px;line-height:1.65;"><strong>□ 온라인 응답 안내:</strong> ${escHtml(d.onlineLink.trim())}</div>`;
    }
    if (activeType === 'payment') {
      const total = calcPaymentTotal(d);
      const payMetaLines = [
        `<strong>□ 1인당 납부 총액:</strong> ${total.toLocaleString('ko-KR')}원`,
        d.dueDate ? `<strong>□ 이체(납부) 일정:</strong> ${escHtml(d.dueDate)}` : '',
        d.payMethod ? `<strong>□ 납부 방법:</strong> ${escHtml(d.payMethod)}` : '',
        d.supportNote ? `<strong>□ 교육비 지원 안내:</strong> ${escHtml(d.supportNote)}` : '',
        d.refundNote ? `<strong>□ 환불 규정 안내:</strong> ${escHtml(d.refundNote)}` : '',
      ].filter(Boolean);
      extraMetaHtml += `<div style="margin-top:8px;font-size:12.5px;line-height:1.72;">${payMetaLines.join('<br />')}</div>`;
    }

    if ((tblModel && tblModel.rows.length > 0) || extraMetaHtml) {
      let tableMarkup = '';
      if (tblModel && tblModel.rows.length > 0) {
        const thead = tblModel.headers
          ? `<thead><tr>${tblModel.headers.map((h) => `<th>${escHtml(h)}</th>`).join('')}</tr></thead>`
          : '';
        const tbody = tblModel.rows.map((r) => {
          if (r.__total) {
            return `<tr class="total-row">${r.cells.map((c, idx) => `<td class="${tblModel.alignments[idx] === 'right' ? 'num' : tblModel.alignments[idx] || ''}">${escHtml(c)}</td>`).join('')}</tr>`;
          }
          if (r.__kv) {
            return `<tr><th style="width:130px;">${escHtml(r.cells[0])}</th><td>${escHtml(r.cells[1])}</td></tr>`;
          }
          return `<tr>${r.map((c, idx) => `<td class="${tblModel.alignments[idx] === 'right' ? 'num' : tblModel.alignments[idx] || ''}">${escHtml(c)}</td>`).join('')}</tr>`;
        }).join('');
        tableMarkup = `<table class="paper-table">${thead}<tbody>${tbody}</tbody></table>`;
      }
      tblWrap.innerHTML = activeType === 'survey'
        ? `${extraMetaHtml}${tableMarkup}`
        : `${tableMarkup}${extraMetaHtml}`;
      tblWrap.classList.remove('hidden');
    } else {
      tblWrap.innerHTML = '';
      tblWrap.classList.add('hidden');
    }

    // 절취선 + 회신서 렌더링
    const slipEl = $('paperSlipSection');
    const slipHtml = renderSlipHtml(d, senderTitle);
    if (slipHtml) {
      slipEl.innerHTML = slipHtml;
      slipEl.classList.remove('hidden');
    } else {
      slipEl.innerHTML = '';
      slipEl.classList.add('hidden');
    }
  }

  // ==================== 다중 내보내기 빌더 ====================
  function buildMobileNoticeText() {
    const d = forms[activeType];
    const school = getSchoolName();
    const sender = getSenderTitle();
    const out = [];
    out.push(`[${school} 가정통신문${d.noticeNo ? ` ${d.noticeNo}` : ''}]`);
    out.push(`📌 ${d.title || '가정통신문'}`);
    out.push('');
    if (d.greeting) out.push(d.greeting);
    if (d.intro) {
      out.push('');
      out.push(d.intro);
    }
    const bodyLines = buildEffectiveBodyLines(activeType, d);
    if (bodyLines.length > 0) {
      out.push('');
      out.push(bodyLines.join('\n'));
    }

    if (activeType === 'survey' && (d.questions || []).length > 0) {
      out.push('');
      out.push('📋 [설문 문항]');
      d.questions.filter((q) => (q.q || '').trim()).forEach((q, idx) => {
        out.push(`${idx + 1}. ${q.q}${q.opts ? ` (${q.opts})` : ''}`);
      });
    } else if (activeType === 'privacy') {
      out.push('');
      out.push(`🔒 [개인정보 수집·이용 안내]`);
      out.push(`• 수집 목적: ${d.purpose}`);
      out.push(`• 수집 항목: ${d.items}`);
      out.push(`• 보유 기간: ${d.retention}`);
      out.push(`• 제3자 제공: ${d.thirdParty}`);
      out.push(`• 동의 거부 권리: ${d.refusalNotice}`);
    } else if (activeType === 'payment' && (d.items || []).length > 0) {
      out.push('');
      out.push('💳 [납부 내역]');
      d.items.filter((it) => (it.name || '').trim()).forEach((it) => {
        const amt = Math.round((Number(it.qty) || 0) * (Number(it.unitPrice) || 0));
        out.push(`• ${it.name}: ${amt.toLocaleString('ko-KR')}원${it.note ? ` (${it.note})` : ''}`);
      });
      out.push(`▶ 1인당 총액: ${calcPaymentTotal(d).toLocaleString('ko-KR')}원`);
    }

    if (d.closing) {
      out.push('');
      out.push(d.closing);
    }

    if (d.slipMode && d.slipMode !== 'none') {
      out.push('');
      out.push(`✂ [회신 안내] ${d.slipTitle || '회신서'}`);
      if (d.slipDeadline) out.push(`• 제출 기한: ${d.slipDeadline}까지 (${d.slipSubmitTo || '담임교사'})`);
      if (d.slipNote) out.push(`• 비고: ${d.slipNote}`);
    }

    out.push('');
    out.push(`${formatDateKorean()}`);
    out.push(`${sender} (${getDeptContact()})`);
    return out.join('\n');
  }

  function textToHwpParagraphs(text) {
    return String(text || '')
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => {
        if (!line) return '<p style="margin:0;padding:0;line-height:1.7;">&nbsp;</p>';
        const escaped = escHtml(line)
          .replace(/^ +/, (m) => '&nbsp;'.repeat(m.length))
          .replace(/  +/g, (m) => '&nbsp;'.repeat(m.length));
        return `<p style="margin:0;padding:0;line-height:1.7;">${escaped}</p>`;
      })
      .join('');
  }

  function buildHwpHtml() {
    const d = forms[activeType];
    const school = getSchoolName();
    const senderTitle = getSenderTitle();
    const bodyLines = buildEffectiveBodyLines(activeType, d);
    const tblModel = buildStructuredTableModel(activeType, d);

    let tableHtml = '';
    if (tblModel && tblModel.rows.length > 0) {
      const ths = tblModel.headers
        ? `<tr>${tblModel.headers.map((h) => `<th style="border:1px solid #64748b;background:#f1f5f9;padding:6px;text-align:center;">${escHtml(h)}</th>`).join('')}</tr>`
        : '';
      const trs = tblModel.rows.map((r) => {
        if (r.__total) {
          return `<tr>${r.cells.map((c, i) => `<td style="border:1px solid #64748b;background:#fff7ed;font-weight:bold;padding:6px;text-align:${tblModel.alignments[i] || 'left'};">${escHtml(c)}</td>`).join('')}</tr>`;
        }
        if (r.__kv) {
          return `<tr><th style="border:1px solid #64748b;background:#f1f5f9;padding:6px;width:130px;text-align:center;">${escHtml(r.cells[0])}</th><td style="border:1px solid #64748b;padding:6px;">${escHtml(r.cells[1])}</td></tr>`;
        }
        return `<tr>${r.map((c, i) => `<td style="border:1px solid #64748b;padding:6px;text-align:${tblModel.alignments[i] || 'left'};">${escHtml(c)}</td>`).join('')}</tr>`;
      }).join('');
      tableHtml = `<table style="width:100%;border-collapse:collapse;margin:10px 0;font-size:10pt;">${ths}${trs}</table>`;
    }

    const slipHtml = (d.slipMode && d.slipMode !== 'none')
      ? `<hr style="border:none;border-top:1.5px dashed #64748b;margin:18px 0 8px;" /><div style="text-align:center;font-size:9pt;color:#64748b;margin-bottom:8px;">✂ 자르는 선 ✂</div>${renderSlipHtml(d, senderTitle).replace(/<div class="cut-line">[\s\S]*?<\/div>/, '').replace(/class="paper-table"/g, 'style="width:100%;border-collapse:collapse;font-size:9.5pt;" border="1"')}`
      : '';

    const tpl = getSchoolTemplate();
    const useBrand = persisted.paperStyle === 'school' || Boolean(tpl.alwaysApplyHeader);
    const accent = useBrand && /^#[0-9a-fA-F]{6}$/.test(tpl.accentColor || '') ? tpl.accentColor : '#1e3a8a';
    const mottoHtml = useBrand && tpl.motto
      ? `<p style="text-align:center;font-size:9.5pt;color:#475569;margin:0 0 4px;">${escHtml(tpl.motto)}</p>`
      : '';
    const footerHtml = useBrand && tpl.footerInfo
      ? `<p style="text-align:center;font-size:8.5pt;color:#64748b;border-top:1px solid #cbd5e1;padding-top:6px;margin-top:14px;">${escHtml(tpl.footerInfo)}</p>`
      : '';

    return `
      <div style="font-family:'맑은 고딕',sans-serif;font-size:10.5pt;color:#111;line-height:1.7;">
        ${mottoHtml}
        <h2 style="text-align:center;letter-spacing:0.2em;color:${accent};border-bottom:3px double ${accent};padding-bottom:6px;margin:0 0 8px;">가 정 통 신 문</h2>
        <table style="width:100%;border-collapse:collapse;margin-bottom:10px;font-size:9.5pt;">
          <tr>
            <th style="border:1px solid #64748b;background:#f1f5f9;padding:5px;width:15%;">학교명</th>
            <td style="border:1px solid #64748b;padding:5px;width:35%;">${escHtml(school)}</td>
            <th style="border:1px solid #64748b;background:#f1f5f9;padding:5px;width:15%;">발행번호</th>
            <td style="border:1px solid #64748b;padding:5px;width:35%;">${escHtml(d.noticeNo)}</td>
          </tr>
          <tr>
            <th style="border:1px solid #64748b;background:#f1f5f9;padding:5px;">수신</th>
            <td style="border:1px solid #64748b;padding:5px;">${escHtml(d.target)}</td>
            <th style="border:1px solid #64748b;background:#f1f5f9;padding:5px;">담당/문의</th>
            <td style="border:1px solid #64748b;padding:5px;">${escHtml(getDeptContact())}</td>
          </tr>
        </table>
        <div style="text-align:center;font-size:13pt;font-weight:bold;background:#f8fafc;border-top:2px solid ${accent};border-bottom:1px solid #334155;padding:8px;margin-bottom:10px;">${escHtml(d.title)}</div>
        ${d.greeting ? `<p style="margin:6px 0;">&nbsp;&nbsp;${escHtml(d.greeting)}</p>` : ''}
        ${d.intro ? `<p style="margin:6px 0;">&nbsp;&nbsp;${escHtml(d.intro)}</p>` : ''}
        ${bodyLines.length > 0 ? `<div style="margin:8px 0;">${textToHwpParagraphs(bodyLines.join('\n'))}</div>` : ''}
        ${tableHtml}
        ${d.closing ? `<p style="margin:8px 0;">&nbsp;&nbsp;${escHtml(d.closing)}</p>` : ''}
        <p style="text-align:center;margin:16px 0 4px;">${escHtml(formatDateKorean())}</p>
        <p style="text-align:center;font-size:14pt;font-weight:bold;letter-spacing:0.15em;margin:4px 0 12px;">${escHtml(senderTitle)}${persisted.showStampHint ? ' [직인 생략]' : ''}</p>
        ${slipHtml}
        ${footerHtml}
      </div>
    `.trim();
  }

  function buildDocxPayload() {
    const d = forms[activeType];
    const p = persisted.profile || {};
    return {
      paperStyle: persisted.paperStyle || 'classic',
      schoolName: getSchoolName(),
      senderTitle: getSenderTitle(),
      showStampHint: Boolean(persisted.showStampHint),
      noticeNo: d.noticeNo || '',
      issueDate: formatDateKorean(),
      target: d.target || '전교생 학부모님',
      department: p.department || '교무기획부',
      contact: p.phone || '',
      title: d.title || '가정통신문',
      greeting: d.greeting || '',
      intro: d.intro || '',
      bodyLines: buildEffectiveBodyLines(activeType, d),
      table: buildStructuredTableModel(activeType, d),
      closing: d.closing || '',
      slip: d.slipMode && d.slipMode !== 'none'
        ? {
          mode: d.slipMode,
          title: d.slipTitle || `${d.title || '가정통신문'} 회신서`,
          deadline: d.slipDeadline || '',
          submitTo: d.slipSubmitTo || '담임교사',
          note: d.slipNote || '',
          questions: d.questions || [],
        }
        : null,
    };
  }

  function buildTemplateFillPayload() {
    const d = forms[activeType];
    const bodyLines = buildEffectiveBodyLines(activeType, d);
    const slipParts = [];
    if (d.slipMode && d.slipMode !== 'none') {
      slipParts.push(`✂ ---------- 자르는 선 ---------- ✂`);
      slipParts.push(d.slipTitle || `${d.title || '가정통신문'} 회신서`);
      if (d.slipDeadline || d.slipSubmitTo) {
        slipParts.push(`제출 기한: ${d.slipDeadline || ''} / 제출처: ${d.slipSubmitTo || '담임교사'}`);
      }
      slipParts.push('(  )학년 (  )반 (  )번  성명: ____________  /  보호자 성명: ____________ (서명)');
    }
    return {
      title: d.title || '가정통신문',
      noticeNo: d.noticeNo || '',
      target: d.target || '전교생 학부모님',
      schoolName: getSchoolName(),
      department: (persisted.profile && persisted.profile.department) || '',
      contact: (persisted.profile && persisted.profile.phone) || '',
      greeting: d.greeting || '',
      intro: d.intro || '',
      body: bodyLines.join('\n'),
      closing: d.closing || '',
      issueDate: formatDateKorean(),
      senderTitle: getSenderTitle(),
      slipText: slipParts.join('\n'),
    };
  }

  function renderSchoolTemplateModal() {
    const tpl = getSchoolTemplate();
    const statusBox = $('tplFileStatusBox');
    const clearFileBtn = $('btnClearTplFile');
    if (tpl.attachedFileExists && tpl.attachedFileName) {
      const phInfo = tpl.hasPlaceholders
        ? ` · 감지된 자동채우기 태그: {{${(tpl.foundPlaceholders || []).join('}}, {{')}}}`
        : (tpl.attachedFileExt === '.hwp'
          ? ' · .hwp 원본 (열기 시 본문 자동 복사 → Ctrl+V)'
          : ' · 원본 보관됨 ([📂 양식열기] 또는 {{제목}}/{{본문}} 태그 추가 시 자동 채우기)');
      statusBox.textContent = `✅ 첨부됨: ${tpl.attachedFileName}${phInfo}`;
      statusBox.classList.add('attached');
      clearFileBtn.classList.remove('hidden');
    } else {
      statusBox.textContent = '아직 첨부된 원본 양식 파일이 없습니다. (.hwpx / .docx 첨부 시 학교명·슬로건·교표/배너 이미지를 자동 분석합니다)';
      statusBox.classList.remove('attached');
      clearFileBtn.classList.add('hidden');
    }

    const bannerPrev = $('tplBannerPreview');
    const clearBannerBtn = $('btnClearBannerImg');
    if (tpl.bannerDataUrl) {
      bannerPrev.innerHTML = `<img src="${tpl.bannerDataUrl}" alt="상단 배너 미리보기" />`;
      clearBannerBtn.classList.remove('hidden');
    } else {
      bannerPrev.textContent = '학교 가정통신문 상단 캡처 이미지(PNG/JPG)를 올리면 A4 상단 배너를 그대로 대체합니다.';
      clearBannerBtn.classList.add('hidden');
    }

    const logoPrev = $('tplLogoPreview');
    const clearLogoBtn = $('btnClearLogoImg');
    if (tpl.logoDataUrl) {
      logoPrev.innerHTML = `<img src="${tpl.logoDataUrl}" alt="학교 교표 미리보기" />`;
      clearLogoBtn.classList.remove('hidden');
    } else {
      logoPrev.textContent = '학교 교표 이미지를 올리면 헤더 좌측에 표시됩니다.';
      clearLogoBtn.classList.add('hidden');
    }

    $('tplMottoInput').value = tpl.motto || '';
    const color = /^#[0-9a-fA-F]{6}$/.test(tpl.accentColor || '') ? tpl.accentColor : '#1e3a8a';
    $('tplAccentColorInput').value = color;
    $('tplAccentHexInput').value = color;
    $('tplFooterInput').value = tpl.footerInfo || '';
    $('tplAlwaysApplyCheck').checked = Boolean(tpl.alwaysApplyHeader);
  }

  // ==================== 대화 수정 (오프라인 즉시 처리 + Gemini AI) ====================
  function appendChatBubble(role, text) {
    const log = $('chatLog');
    const div = document.createElement('div');
    div.className = `nm-bubble ${role}`;
    div.textContent = text;
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
  }

  function tryOfflineChatEdit(cmd) {
    const d = forms[activeType];
    const t = cmd.trim();

    if (/신청서|참가\s*신청|절취선\s*추가/.test(t) && !/제거|삭제|빼/.test(t)) {
      d.slipMode = 'apply';
      d.slipTitle = d.slipTitle || `${(d.title || '행사').replace(/안내$/, '').trim()} 참가 신청서`;
      renderForm();
      renderPaper();
      return '하단에 ✂ 절취선과 [참가 신청서(참가/불참)] 회신서를 추가했습니다!';
    }
    if (/동의서\s*추가/.test(t)) {
      d.slipMode = 'consent';
      d.slipTitle = d.slipTitle || `${(d.title || '가정통신문').replace(/안내$/, '').trim()} 동의서`;
      renderForm();
      renderPaper();
      return '하단에 ✂ 절취선과 [동의서(동의함/동의하지 않음)] 회신서를 추가했습니다!';
    }
    if (/상담\s*희망서/.test(t)) {
      d.slipMode = 'consult';
      d.slipTitle = d.slipTitle || '학부모 상담 희망서';
      renderForm();
      renderPaper();
      return '하단에 ✂ 절취선과 [학부모 상담 희망서] 회신서를 추가했습니다!';
    }
    if (/회신서|절취선/.test(t) && /제거|삭제|빼|없애/.test(t)) {
      d.slipMode = 'none';
      renderForm();
      renderPaper();
      return '하단 절취선과 회신서를 제거했습니다.';
    }

    const monthMatch = t.match(/(\d{1,2})\s*월\s*인사말/);
    if (monthMatch || /계절\s*인사말/.test(t)) {
      const m = monthMatch ? Number(monthMatch[1]) : (new Date().getMonth() + 1);
      const found = seasonalGreetings.find((g) => g.months.includes(m)) || getRecommendedGreeting();
      d.greeting = found.text;
      renderForm();
      renderPaper();
      return `${found.tag} 계절 인사말로 교체했습니다!`;
    }

    const deadlineMatch = t.match(/마감(?:일)?[을은는이가]?\s*([^\s,]+(?:\s*\([월화수목금토일]\))?)(?:으로|로)?\s*(?:바꿔|변경|수정)/);
    if (deadlineMatch) {
      d.slipDeadline = deadlineMatch[1].trim();
      if (d.slipMode === 'none') d.slipMode = 'apply';
      renderForm();
      renderPaper();
      return `회신서 제출 마감일을 '${d.slipDeadline}'(으)로 변경했습니다!`;
    }

    if (/따뜻|친근|부드럽/.test(t) && !(persisted.geminiApiKey || '').trim()) {
      if (!d.greeting) d.greeting = getRecommendedGreeting().text;
      if (d.body) d.body = formatNoticeBodyOffline(d.body);
      if (!d.closing) d.closing = '가정에 늘 건강과 따뜻한 웃음이 가득하시기를 기원하며, 자녀의 행복한 성장을 위해 학교도 최선을 다하겠습니다.';
      renderForm();
      renderPaper();
      return '계절 인사말·따뜻한 맺음말과 □/○ 본문 문체를 부드럽게 정돈했습니다! (더 자연스러운 문장 윤문은 Gemini API 키 연결 시 지원됩니다)';
    }

    return null;
  }

  async function handleChatSend(overrideCmd = null) {
    const input = $('chatInput');
    const cmd = (overrideCmd !== null ? overrideCmd : input.value).trim();
    if (!cmd) return;
    if (overrideCmd === null) input.value = '';

    appendChatBubble('user', cmd);

    const hasKey = Boolean((persisted.geminiApiKey || '').trim());
    const wantsTranslate = /다국어|다문화|영어|중국어|베트남어|번역/.test(cmd);

    // API 키가 없을 때는 오프라인 빠른 수정 시도
    if (!hasKey) {
      const offlineReply = tryOfflineChatEdit(cmd);
      if (offlineReply) {
        appendChatBubble('bot', offlineReply);
        return;
      }
      if (wantsTranslate) {
        appendChatBubble('bot', '다문화 가정용 영어·중국어·베트남어 요약 번역은 좌측 하단 [✨ AI]에서 무료 Gemini API 키를 연결하면 즉시 자동으로 생성됩니다!');
        return;
      }
      appendChatBubble('bot', '오프라인 빠른 수정으로 "참가신청서 추가", "회신서 제거", "3월 인사말", "마감일을 12월 20일로 바꿔줘" 등을 바로 처리할 수 있습니다. 자유로운 문장 수정은 [✨ AI]에서 Gemini API 키를 연결해 주세요!');
      return;
    }

    const sendBtn = $('btnChatSend');
    sendBtn.disabled = true;
    sendBtn.textContent = '수정 중…';
    try {
      const d = forms[activeType];
      const res = await api.generateAi({
        noticeType: activeType,
        prompt: cmd,
        profile: persisted.profile,
        currentData: d,
        mode: wantsTranslate ? 'translate' : 'chat',
      });
      if (res && res.ok && res.data) {
        if (wantsTranslate && res.data.summaryBlock) {
          d.body = `${(d.body || '').trim()}\n\n${res.data.summaryBlock.trim()}`.trim();
          renderForm();
          renderPaper();
          appendChatBubble('bot', res.data.reply || '다문화 가정용 다국어 핵심 요약을 본문 하단에 추가했습니다!');
        } else {
          if (res.data.title) d.title = res.data.title;
          if (res.data.greeting) d.greeting = res.data.greeting;
          if (res.data.intro) d.intro = res.data.intro;
          if (res.data.body) d.body = res.data.body;
          if (res.data.closing) d.closing = res.data.closing;
          renderForm();
          renderPaper();
          appendChatBubble('bot', res.data.reply || `요청하신 내용을 반영했습니다! (${res.model})`);
        }
      } else {
        appendChatBubble('bot', (res && res.error) || 'AI 수정에 실패했습니다.');
      }
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = '보내기';
    }
  }

  // ==================== 보관함 (내 템플릿 & 최근 가정통신문) ====================
  async function recordRecentNotice() {
    const d = forms[activeType];
    const title = (d.title || '제목 없는 가정통신문').trim();
    const item = {
      id: `rec-${Date.now()}`,
      title,
      noticeType: activeType,
      savedAt: new Date().toLocaleString('ko-KR'),
      data: JSON.parse(JSON.stringify(d)),
    };
    const nextRecent = [item, ...(persisted.recentNotices || []).filter((r) => r.title !== title)].slice(0, 20);
    const res = await api.saveState({ recentNotices: nextRecent });
    if (res && res.state) persisted = res.state;
  }

  function renderLibraryLists() {
    const typeName = (id) => (noticeTypes.find((t) => t.id === id) || {}).shortName || id;

    const tplWrap = $('savedTemplatesList');
    const tpls = persisted.savedTemplates || [];
    if (tpls.length === 0) {
      tplWrap.innerHTML = '<div class="nm-list-meta">아직 저장한 템플릿이 없습니다. 상단 [⭐ 저장]으로 자주 쓰는 가정통신문을 저장해 두세요.</div>';
    } else {
      tplWrap.innerHTML = '';
      tpls.forEach((tpl) => {
        const row = document.createElement('div');
        row.className = 'nm-list-item';
        row.innerHTML = `
          <div>
            <div class="nm-list-title">${escHtml(tpl.name)}</div>
            <div class="nm-list-meta">${escHtml(typeName(tpl.noticeType))} · ${escHtml(tpl.savedAt || '')}</div>
          </div>
          <div class="nm-list-actions">
            <button class="nm-btn nm-btn-primary btn-load">불러오기</button>
            <button class="nm-btn nm-btn-outline btn-del">삭제</button>
          </div>
        `;
        row.querySelector('.btn-load').addEventListener('click', () => {
          activeType = tpl.noticeType || 'general';
          forms[activeType] = { ...createEmptyForm(activeType), ...JSON.parse(JSON.stringify(tpl.data || {})) };
          renderRail();
          renderModeSection();
          renderForm();
          renderPaper();
          $('libraryModal').classList.add('hidden');
          showToast(`'${tpl.name}' 템플릿을 불러왔습니다!`, 'success');
        });
        row.querySelector('.btn-del').addEventListener('click', async () => {
          const next = (persisted.savedTemplates || []).filter((x) => x.id !== tpl.id);
          const res = await api.saveState({ savedTemplates: next });
          if (res && res.state) persisted = res.state;
          renderHeaderStatus();
          renderLibraryLists();
        });
        tplWrap.appendChild(row);
      });
    }

    const recWrap = $('recentNoticesList');
    const recs = persisted.recentNotices || [];
    if (recs.length === 0) {
      recWrap.innerHTML = '<div class="nm-list-meta">최근 복사하거나 저장한 가정통신문이 여기에 자동으로 기록됩니다.</div>';
    } else {
      recWrap.innerHTML = '';
      recs.forEach((rec) => {
        const row = document.createElement('div');
        row.className = 'nm-list-item';
        row.innerHTML = `
          <div>
            <div class="nm-list-title">${escHtml(rec.title)}</div>
            <div class="nm-list-meta">${escHtml(typeName(rec.noticeType))} · ${escHtml(rec.savedAt || '')}</div>
          </div>
          <div class="nm-list-actions">
            <button class="nm-btn nm-btn-outline btn-load">열기</button>
          </div>
        `;
        row.querySelector('.btn-load').addEventListener('click', () => {
          activeType = rec.noticeType || 'general';
          forms[activeType] = { ...createEmptyForm(activeType), ...JSON.parse(JSON.stringify(rec.data || {})) };
          renderRail();
          renderModeSection();
          renderForm();
          renderPaper();
          $('libraryModal').classList.add('hidden');
          showToast('최근 가정통신문을 불러왔습니다!', 'success');
        });
        recWrap.appendChild(row);
      });
    }
  }

  function renderGreetingsModal() {
    const curMonth = new Date().getMonth() + 1;
    const list = $('greetingsList');
    list.innerHTML = '';
    const sorted = [...seasonalGreetings].sort((a, b) => {
      const aRec = a.months.includes(curMonth) ? 1 : 0;
      const bRec = b.months.includes(curMonth) ? 1 : 0;
      return bRec - aRec;
    });

    sorted.forEach((g) => {
      const isRec = g.months.includes(curMonth);
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `nm-greeting-card${isRec ? ' recommended' : ''}`;
      card.innerHTML = `
        <div class="nm-greeting-tag">
          <span>${escHtml(g.tag)}</span>
          ${isRec ? '<span>✨ 이달의 추천</span>' : ''}
        </div>
        <div class="nm-greeting-text">${escHtml(g.text)}</div>
      `;
      card.addEventListener('click', () => {
        forms[activeType].greeting = g.text;
        renderForm();
        renderPaper();
        $('greetingsModal').classList.add('hidden');
        showToast(`${g.tag} 인사말을 적용했습니다!`, 'success');
      });
      list.appendChild(card);
    });
  }

  // ==================== 이벤트 바인딩 ====================
  function bindEvents() {
    // 좌측 패널 전환 (작성 vs 대화 수정)
    const switchPanel = (mode) => {
      const isChat = mode === 'chat';
      $('panelCompose').classList.toggle('hidden', isChat);
      $('panelChat').classList.toggle('hidden', !isChat);
      $('btnPanelCompose').classList.toggle('active', !isChat);
      $('btnPanelChat').classList.toggle('active', isChat);
      if (isChat) $('chatInput').focus();
    };
    $('btnPanelCompose').addEventListener('click', () => switchPanel('compose'));
    $('btnPanelChat').addEventListener('click', () => switchPanel('chat'));
    $('btnJumpToChat').addEventListener('click', () => switchPanel('chat'));

    // 우측 A4 용지 직접 클릭 편집 양방향 동기화
    const bindPaperEdit = (elId, fieldKey, formInputId) => {
      const el = $(elId);
      el.addEventListener('input', () => {
        forms[activeType][fieldKey] = el.innerText;
        const formEl = $(formInputId);
        if (formEl) formEl.value = el.innerText;
      });
    };
    bindPaperEdit('paperTitle', 'title', 'fTitle');
    bindPaperEdit('paperGreeting', 'greeting', 'fGreeting');
    bindPaperEdit('paperIntro', 'intro', 'fIntro');
    bindPaperEdit('paperBody', 'body', 'fBody');
    bindPaperEdit('paperClosing', 'closing', 'fClosing');

    // 용지 스타일 4종 전환 (학교양식 미설정 시 첨부 모달 바로 안내)
    document.querySelectorAll('#paperStyleSwitcher .sp-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const style = btn.dataset.style || 'classic';
        if (style === 'school' && !hasAnySchoolTemplate()) {
          renderSchoolTemplateModal();
          $('schoolTemplateModal').classList.remove('hidden');
          showToast('먼저 학교 고유 양식 파일이나 배너·교표를 첨부해 주세요!', 'info');
          return;
        }
        persisted.paperStyle = style;
        renderHeaderStatus();
        renderPaper();
        await api.saveState({ paperStyle: style });
        showToast(`용지 디자인을 '${btn.textContent}' 스타일로 변경했습니다.`);
      });
    });

    // 학교 고유 양식 모달 열기 & 파일·이미지 첨부 이벤트
    const openSchoolTplModal = () => {
      renderSchoolTemplateModal();
      $('schoolTemplateModal').classList.remove('hidden');
    };
    $('btnOpenSchoolTemplate').addEventListener('click', openSchoolTplModal);

    $('btnPickTplFile').addEventListener('click', async () => {
      const res = await api.pickTemplateFile();
      if (res && res.canceled) return;
      if (res && res.ok && res.state) {
        persisted = res.state;
        renderHeaderStatus();
        renderPaper();
        renderSchoolTemplateModal();
        const hints = (res.imported && res.imported.extractedHints) || {};
        const found = [];
        if (hints.schoolName) found.push(`학교명(${hints.schoolName})`);
        if (res.imported && res.imported.extractedBannerPath) found.push('상단 배너');
        if (res.imported && res.imported.extractedLogoPath) found.push('교표');
        if (res.imported && res.imported.hasPlaceholders) found.push(`자동태그 ${res.imported.foundPlaceholders.length}개`);
        showToast(
          found.length > 0
            ? `학교 양식을 첨부했습니다! 자동 감지: ${found.join(', ')}`
            : `학교 원본 양식 '${res.imported.attachedFileName}'을(를) 첨부했습니다!`,
          'success',
        );
      } else {
        showToast((res && res.error) || '양식 파일 첨부에 실패했습니다.', 'error');
      }
    });

    $('btnClearTplFile').addEventListener('click', async () => {
      const res = await api.clearTemplateAsset('file');
      if (res && res.state) persisted = res.state;
      renderHeaderStatus();
      renderPaper();
      renderSchoolTemplateModal();
      showToast('첨부한 원본 양식 파일을 삭제했습니다.');
    });

    $('btnPickBannerImg').addEventListener('click', async () => {
      const res = await api.pickTemplateImage('banner');
      if (res && res.canceled) return;
      if (res && res.ok && res.state) {
        persisted = res.state;
        renderHeaderStatus();
        renderPaper();
        renderSchoolTemplateModal();
        showToast('학교 상단 헤더 배너 이미지를 적용했습니다!', 'success');
      }
    });

    $('btnClearBannerImg').addEventListener('click', async () => {
      const res = await api.clearTemplateAsset('banner');
      if (res && res.state) persisted = res.state;
      renderHeaderStatus();
      renderPaper();
      renderSchoolTemplateModal();
    });

    $('btnPickLogoImg').addEventListener('click', async () => {
      const res = await api.pickTemplateImage('logo');
      if (res && res.canceled) return;
      if (res && res.ok && res.state) {
        persisted = res.state;
        renderHeaderStatus();
        renderPaper();
        renderSchoolTemplateModal();
        showToast('학교 교표(로고) 이미지를 적용했습니다!', 'success');
      }
    });

    $('btnClearLogoImg').addEventListener('click', async () => {
      const res = await api.clearTemplateAsset('logo');
      if (res && res.state) persisted = res.state;
      renderHeaderStatus();
      renderPaper();
      renderSchoolTemplateModal();
    });

    $('tplAccentColorInput').addEventListener('input', () => {
      $('tplAccentHexInput').value = $('tplAccentColorInput').value;
    });
    $('tplAccentHexInput').addEventListener('input', () => {
      if (/^#[0-9a-fA-F]{6}$/.test($('tplAccentHexInput').value.trim())) {
        $('tplAccentColorInput').value = $('tplAccentHexInput').value.trim();
      }
    });

    $('btnSaveSchoolTpl').addEventListener('click', async () => {
      const hex = /^#[0-9a-fA-F]{6}$/.test($('tplAccentHexInput').value.trim())
        ? $('tplAccentHexInput').value.trim()
        : $('tplAccentColorInput').value;
      const res = await api.saveState({
        paperStyle: 'school',
        schoolTemplate: {
          motto: $('tplMottoInput').value.trim(),
          accentColor: hex,
          footerInfo: $('tplFooterInput').value.trim(),
          alwaysApplyHeader: $('tplAlwaysApplyCheck').checked,
        },
      });
      if (res && res.state) persisted = res.state;
      renderHeaderStatus();
      renderPaper();
      $('schoolTemplateModal').classList.add('hidden');
      showToast('우리 학교 고유 양식을 저장하고 적용했습니다!', 'success');
    });

    $('btnResetSchoolTpl').addEventListener('click', async () => {
      const res = await api.clearTemplateAsset('all');
      if (res && res.state) persisted = res.state;
      if (persisted.paperStyle === 'school') {
        const sRes = await api.saveState({ paperStyle: 'classic' });
        if (sRes && sRes.state) persisted = sRes.state;
      }
      renderHeaderStatus();
      renderPaper();
      renderSchoolTemplateModal();
      showToast('학교 고유 양식 설정을 초기화했습니다.');
    });

    // 첨부된 학교 원본 양식 열기 / {{태그}} 자동 채우기 저장
    $('btnOpenAttachedTpl').addEventListener('click', async () => {
      const bodyOnly = buildMobileNoticeText();
      const res = await api.openAttachedTemplate({ text: bodyOnly });
      if (res && !res.ok) showToast(res.error || '원본 양식을 열지 못했습니다.', 'error');
    });

    $('btnFillAttachedTpl').addEventListener('click', async () => {
      const res = await api.exportFilledTemplate(buildTemplateFillPayload());
      if (res && res.canceled) return;
      if (res && res.ok) {
        recordRecentNotice();
        showToast(
          res.replacedCount > 0
            ? `학교 원본 양식에 ${res.replacedCount}개 항목을 채워 저장했습니다!`
            : '양식 사본을 저장했습니다. ({{제목}}/{{본문}} 태그를 넣으면 자동 치환됩니다)',
          res.replacedCount > 0 ? 'success' : 'warn',
        );
      } else if (res && res.error) {
        showToast(res.error, 'error');
      }
    });

    // 초안 완성 CTA (AI 연결 시 Gemini, 미연결 시 오프라인 □/○ 자동 정리)
    $('btnGenerateDraft').addEventListener('click', async () => {
      const d = forms[activeType];
      const btn = $('btnGenerateDraft');

      if ((persisted.geminiApiKey || '').trim() && (activeType === 'general' || activeType === 'consent' || activeType === 'survey')) {
        const seedPrompt = `제목: ${d.title}\n수신: ${d.target}\n도입: ${d.intro}\n메모/본문:\n${d.body}`;
        if (!d.title && !d.body) {
          showToast('제목이나 메모를 먼저 입력하거나 [🪄 예시] 버튼을 눌러 보세요.', 'warn');
          return;
        }
        btn.disabled = true;
        btn.textContent = '✨ AI가 학부모용 가정통신문을 정성껏 작성 중…';
        try {
          const res = await api.generateAi({
            noticeType: activeType,
            prompt: seedPrompt,
            profile: persisted.profile,
            currentData: d,
            mode: 'draft',
          });
          if (res && res.ok && res.data) {
            if (res.data.title) d.title = res.data.title;
            if (res.data.target) d.target = res.data.target;
            if (res.data.greeting) d.greeting = res.data.greeting;
            if (res.data.intro) d.intro = res.data.intro;
            if (res.data.body) d.body = res.data.body;
            if (res.data.closing) d.closing = res.data.closing;
            if (res.data.slipMode) d.slipMode = res.data.slipMode;
            if (res.data.slipTitle) d.slipTitle = res.data.slipTitle;
            if (res.data.slipDeadline) d.slipDeadline = res.data.slipDeadline;
            if (Array.isArray(res.data.questions) && res.data.questions.length > 0) d.questions = res.data.questions;
            renderForm();
            renderPaper();
            showToast(`AI(${res.model})가 가정통신문 초안을 완성했습니다!`, 'success');
            return;
          }
        } finally {
          btn.disabled = false;
          renderModeSection();
        }
      }

      // 오프라인 즉시 변환
      if (!d.greeting) d.greeting = getRecommendedGreeting().text;
      if (d.body && d.body.trim()) d.body = formatNoticeBodyOffline(d.body);
      if (!d.closing) d.closing = '학부모님의 많은 관심과 협조 부탁드리며, 가정에 건강과 평안이 가득하시기를 기원합니다.';
      renderForm();
      renderPaper();
      showToast('가정통신문 서식(계절 인사말 · □/○ 항목 · 맺음말)을 깔끔하게 정리했습니다!', 'success');
    });

    // 프리셋 보조 버튼들
    $('btnPickGreeting').addEventListener('click', () => { renderGreetingsModal(); $('greetingsModal').classList.remove('hidden'); });
    $('btnOpenGreetings').addEventListener('click', () => { renderGreetingsModal(); $('greetingsModal').classList.remove('hidden'); });

    $('btnFillExample').addEventListener('click', () => {
      const list = presets[activeType] || [];
      if (list.length > 0) {
        const pick = list[Math.floor(Math.random() * list.length)];
        applyPreset(activeType, pick);
        showToast(`'${pick.name}' 예시를 채웠습니다!`, 'success');
      }
    });

    $('btnClearForm').addEventListener('click', () => {
      forms[activeType] = createEmptyForm(activeType);
      renderForm();
      renderPaper();
      showToast('입력 내용을 초기화했습니다.');
    });

    $('btnSaveAsTemplate').addEventListener('click', async () => {
      const d = forms[activeType];
      const name = (d.title || '').trim();
      if (!name) {
        showToast('가정통신문 제목을 먼저 입력해 주세요.', 'warn');
        return;
      }
      const tpl = {
        id: `ntpl-${Date.now()}`,
        name,
        noticeType: activeType,
        savedAt: new Date().toLocaleDateString('ko-KR'),
        data: JSON.parse(JSON.stringify(d)),
      };
      const res = await api.saveState({ savedTemplates: [tpl, ...(persisted.savedTemplates || [])].slice(0, 40) });
      if (res && res.state) persisted = res.state;
      renderHeaderStatus();
      showToast(`'${name}'을(를) 내 템플릿으로 저장했습니다!`, 'success');
    });

    // 우측 상단 액션 독 (복사 · DOCX · PDF · 인쇄 · K-에듀파인 발송기안)
    $('btnCopyMobile').addEventListener('click', async () => {
      await api.copyRich({ text: buildMobileNoticeText() });
      recordRecentNotice();
      showToast('학교알리미·e알리미·카톡용 가정통신문 텍스트를 복사했습니다!', 'success');
    });

    $('btnCopyHwp').addEventListener('click', async () => {
      await api.copyRich({ text: buildMobileNoticeText(), html: buildHwpHtml() });
      recordRecentNotice();
      showToast('한글(HWP) 서식(표·절취선 포함)을 복사했습니다! (Ctrl+V)', 'success');
    });

    $('btnExportDocx').addEventListener('click', async () => {
      const res = await api.exportDocx(buildDocxPayload());
      if (res && res.ok) {
        recordRecentNotice();
        showToast('Word / 한글 호환(.docx) 파일로 저장했습니다!', 'success');
      }
    });

    $('btnExportPdf').addEventListener('click', async () => {
      const d = forms[activeType];
      const res = await api.exportPdf({ title: d.title || '가정통신문' });
      if (res && res.ok) {
        recordRecentNotice();
        showToast('A4 PDF 파일로 저장했습니다!', 'success');
      }
    });

    $('btnPrint').addEventListener('click', async () => {
      await api.printPage();
    });

    $('btnOpenEdufine').addEventListener('click', async () => {
      const d = forms[activeType];
      await recordRecentNotice();
      await api.openEdufineDraft({
        title: d.title || '가정통신문',
        target: d.target || '전교생 학부모',
        noticeNo: d.noticeNo || '',
        bodySummary: buildEffectiveBodyLines(activeType, d).join('\n'),
        schoolName: getSchoolName(),
      });
      showToast('가정통신문 발송 내부기안을 생성해 K-에듀파인 [기안]과 연동합니다!', 'success');
    });

    // 채팅 이벤트
    $('btnChatSend').addEventListener('click', () => handleChatSend());
    $('chatInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleChatSend();
      }
    });
    document.querySelectorAll('#chatQuickChips .nm-qchip').forEach((btn) => {
      btn.addEventListener('click', () => handleChatSend(btn.dataset.cmd));
    });

    // 모달 공통 닫기
    document.querySelectorAll('[data-close]').forEach((b) => {
      b.addEventListener('click', () => $(b.dataset.close).classList.add('hidden'));
    });

    // 프로필 모달
    $('btnOpenProfile').addEventListener('click', () => {
      const p = persisted.profile || {};
      $('profSchoolName').value = p.schoolName || '';
      $('profSenderSuffix').value = persisted.senderSuffix !== undefined ? persisted.senderSuffix : '장';
      $('profDepartment').value = p.department || '';
      $('profName').value = p.authorName || '';
      $('profPhone').value = p.phone || '';
      $('profEmail').value = p.email || '';
      $('profAddress').value = p.address || '';
      $('profShowStampHint').checked = persisted.showStampHint !== false;
      $('profileModal').classList.remove('hidden');
    });

    $('btnSaveProfile').addEventListener('click', async () => {
      const profile = {
        ...(persisted.profile || {}),
        schoolName: $('profSchoolName').value.trim() || '○○고등학교',
        department: $('profDepartment').value.trim(),
        authorName: $('profName').value.trim(),
        phone: $('profPhone').value.trim(),
        email: $('profEmail').value.trim(),
        address: $('profAddress').value.trim(),
      };
      const res = await api.saveState({
        profile,
        senderSuffix: $('profSenderSuffix').value.trim(),
        showStampHint: $('profShowStampHint').checked,
      });
      if (res && res.state) persisted = res.state;
      renderHeaderStatus();
      renderPaper();
      $('profileModal').classList.add('hidden');
      showToast('우리 학교·발신명의 프로필을 저장했습니다! (공문 메이커와 자동 공유)', 'success');
    });

    // 보관함 모달
    $('btnOpenLibrary').addEventListener('click', () => {
      renderLibraryLists();
      $('libraryModal').classList.remove('hidden');
    });

    // AI 설정 모달 (공문 메이커와 동일 최신 모델 자동 동기화)
    const populateModelSelect = (liveModels = [], selectedVal = 'auto', recommended = '') => {
      const sel = $('aiModelSelect');
      if (!sel) return;
      const autoLabel = recommended
        ? `✨ 자동 최신 모델 (현재 최신: ${recommended} · 권장)`
        : '✨ 자동 최신 모델 (항상 최신 Gemini 자동 선택 · 권장)';
      sel.innerHTML = `<option value="auto">${escHtml(autoLabel)}</option>`;
      const list = liveModels.length > 0
        ? liveModels
        : [
          { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' },
          { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro' },
          { id: 'gemini-2.0-flash', displayName: 'Gemini 2.0 Flash' },
        ];
      list.forEach((m) => {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.displayName && m.displayName !== m.id ? `${m.id} (${m.displayName})` : m.id;
        sel.appendChild(opt);
      });
      sel.value = Array.from(sel.options).some((o) => o.value === selectedVal) ? selectedVal : 'auto';
    };

    const refreshLiveModels = async (keyOverride = null, forceRefresh = false) => {
      const key = (keyOverride !== null ? keyOverride : $('aiApiKeyInput').value).trim();
      const statusEl = $('aiModelStatus');
      if (!key) {
        if (statusEl) statusEl.textContent = '';
        populateModelSelect([], persisted.geminiModel || 'auto');
        return null;
      }
      if (statusEl) statusEl.textContent = '최신 모델 조회 중…';
      const btn = $('btnFetchModels');
      if (btn) btn.disabled = true;
      try {
        const res = await api.listModels({ apiKey: key, forceRefresh });
        if (res && res.ok && Array.isArray(res.models) && res.models.length > 0) {
          populateModelSelect(res.models, $('aiModelSelect').value || persisted.geminiModel || 'auto', res.recommended);
          if (statusEl) statusEl.textContent = `최신 ${res.models.length}개 동기화됨 (추천: ${res.recommended})`;
          return res;
        }
        if (statusEl) statusEl.textContent = (res && res.error) ? `조회 실패: ${res.error}` : '';
        return res;
      } finally {
        if (btn) btn.disabled = false;
      }
    };

    const openAiModal = () => {
      $('aiApiKeyInput').value = persisted.geminiApiKey || '';
      populateModelSelect([], persisted.geminiModel || 'auto');
      $('aiModal').classList.remove('hidden');
      if ((persisted.geminiApiKey || '').trim()) {
        refreshLiveModels(persisted.geminiApiKey, false);
      }
    };

    $('btnOpenAiSettings').addEventListener('click', openAiModal);
    $('btnChatOpenAi').addEventListener('click', openAiModal);
    $('btnFetchModels').addEventListener('click', async () => {
      const res = await refreshLiveModels(null, true);
      if (res && res.ok) {
        showToast(`최신 Gemini 모델 ${res.models.length}개를 불러왔습니다!`, 'success');
      } else {
        showToast((res && res.error) || 'API 키를 확인해 주세요.', 'error');
      }
    });

    $('btnSaveAiSettings').addEventListener('click', async () => {
      const key = $('aiApiKeyInput').value.trim();
      let selectedModel = $('aiModelSelect').value || 'auto';
      if (key) {
        const live = await refreshLiveModels(key, true);
        if (live && live.ok && live.recommended && selectedModel !== 'auto' && !live.models.some((m) => m.id === selectedModel)) {
          selectedModel = 'auto';
        }
      }
      const res = await api.saveState({ geminiApiKey: key, geminiModel: selectedModel });
      if (res && res.state) persisted = res.state;
      renderHeaderStatus();
      $('aiModal').classList.add('hidden');
      showToast(key ? 'Gemini API 설정을 저장했습니다! (공문 메이커와 공유됨)' : '오프라인 모드로 설정했습니다.', 'success');
    });
  }

  async function init() {
    const initData = await api.getInitData();
    persisted = initData.state || persisted;
    noticeTypes = initData.noticeTypes || [];
    slipModes = initData.slipModes || [];
    seasonalGreetings = initData.seasonalGreetings || [];
    presets = initData.presets || {};

    // 각 유형별 첫 실전 프리셋으로 즉시 체험 가능하게 초기화
    ['general', 'consent', 'survey', 'privacy', 'payment'].forEach((t) => {
      if (presets[t] && presets[t][0]) {
        applyPreset(t, presets[t][0]);
      }
    });

    bindEvents();
    renderRail();
    renderHeaderStatus();
    renderModeSection();
    renderForm();
    renderPaper();
  }

  init();
})();
