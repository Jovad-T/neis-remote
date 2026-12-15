/* global docMakerApi */

(() => {
  const api = window.docMakerApi;

  let persisted = {
    profile: { schoolName: '○○고등학교', department: '교무기획부', authorRole: '교사', authorName: '', phone: '', email: '', address: '' },
    geminiApiKey: '',
    geminiModel: 'gemini-2.5-flash',
    savedTemplates: [],
    recentDocs: [],
  };
  let docTypes = [];
  let presets = {};
  let edufineForms = [];

  let activeType = 'internal';
  let toastTimer = null;

  const HANGUL_SEQ = ['가', '나', '다', '라', '마', '바', '사', '아', '자', '차', '카', '타', '파', '하'];

  const MODE_META = {
    internal: {
      badge: '일반 공문 스튜디오',
      desc: '자유 메모를 행정규정(1. 관련: ~호. / 가. / 1) / 붙임·끝.)으로 자동 조립',
      cardTitle: '제목과 핵심 메모만 가볍게 적어보세요',
      cta: '⚡ 행정 서식(1. 가. 1))으로 초안 완성',
    },
    pumui: {
      badge: '지출품의 스튜디오',
      desc: '학교회계 품목·수량·단가 실시간 계산 + AI 자동 작성 + 한글 금액 변환',
      cardTitle: 'AI 요청 메모 또는 품의 건명·품목을 입력해 주세요',
      cta: '✨ AI로 지출품의서 · 품목표 자동 작성',
    },
    plan: {
      badge: '계획 · 결과 스튜디오',
      desc: '교내 행사·체험학습·동아리 운영 계획서·결과보고서 + AI 자동 작성',
      cardTitle: 'AI 요청 메모 또는 행사 개요·세부 일정을 입력해 주세요',
      cta: '✨ AI로 계획서 · 세부일정표 자동 작성',
    },
    external: {
      badge: '대외 공문 스튜디오',
      desc: '외부 강사 위촉·기관 협조 요청 (수신·경유·발신명의 자동 구성)',
      cardTitle: '수신처와 요청 내용을 메모처럼 적어주세요',
      cta: '⚡ 대외 공문 서식(1. 가. 1))으로 초안 완성',
    },
  };

  // 문서 유형별 입력 상태 + 오른쪽 편집 영역 상태
  const forms = {
    internal: { title: '', memo: '', receiver: '내부결재', via: '', renderedBody: '' },
    pumui: { aiMemo: '', title: '', budgetCode: '', reason: '', dueDate: '', vatIncluded: true, items: [], note: '' },
    plan: { aiMemo: '', subMode: 'plan', title: '', purpose: '', period: '', place: '', target: '', schedule: [], budgetSummary: '', effectOrResult: '', nextSteps: '' },
    external: { title: '', memo: '', receiver: '수신처 기관장 귀하', via: '', renderedBody: '' },
  };

  const $ = (id) => document.getElementById(id);

  function showToast(msg, type = 'info') {
    const el = $('dmToast');
    if (!el) return;
    el.textContent = msg;
    el.className = `dm-toast ${type}`;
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

  function formatTodayKorean() {
    const d = new Date();
    const days = ['일', '월', '화', '수', '목', '금', '토'];
    return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.(${days[d.getDay()]})`;
  }

  function formatTodayShort() {
    const d = new Date();
    return `${d.getFullYear()}. ${d.getMonth() + 1}. ${d.getDate()}.`;
  }

  function numberToKoreanCurrency(amount) {
    const num = Math.max(0, Math.round(Number(amount) || 0));
    const formatted = num.toLocaleString('ko-KR');
    if (num === 0) return '금영원정(₩0)';
    const digits = ['', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구'];
    const smallUnits = ['', '십', '백', '천'];
    const bigUnits = ['', '만', '억', '조'];
    const str = String(num);
    const groups = [];
    for (let i = str.length; i > 0; i -= 4) groups.unshift(str.slice(Math.max(0, i - 4), i));
    const parts = [];
    for (let gIdx = 0; gIdx < groups.length; gIdx++) {
      const grp = groups[gIdx];
      let grpStr = '';
      for (let i = 0; i < grp.length; i++) {
        const d = Number(grp[i]);
        if (d === 0) continue;
        grpStr += digits[d] + smallUnits[grp.length - 1 - i];
      }
      if (grpStr) parts.push(grpStr + (bigUnits[groups.length - 1 - gIdx] || ''));
    }
    return `금${parts.join('')}원정(₩${formatted})`;
  }

  function calcPumuiTotals() {
    const d = forms.pumui;
    const subtotal = (d.items || []).reduce((acc, it) => acc + Math.round((Math.max(0, Number(it.qty) || 0)) * (Math.max(0, Number(it.unitPrice) || 0))), 0);
    const vat = d.vatIncluded ? 0 : Math.round(subtotal * 0.1);
    const total = subtotal + vat;
    return { subtotal, vat, total, korean: numberToKoreanCurrency(total) };
  }

  // ==================== 핵심 1: 오프라인 자유 메모 → 행정업무운영편람(1. 가. 1)) 자동 변환기 ====================
  function polishSentenceCasualToOfficial(line) {
    let s = String(line || '').trim();
    s = s.replace(/참석\s*바람\.?$/, '참석하여 주시기 바랍니다.');
    s = s.replace(/제출\s*바람\.?$/, '제출하여 주시기 바랍니다.');
    s = s.replace(/협조\s*바람\.?$/, '협조하여 주시기 바랍니다.');
    s = s.replace(/참고\s*바람\.?$/, '참고하시기 바랍니다.');
    s = s.replace(/바람\.?$/, '바랍니다.');
    s = s.replace(/예정임\.?$/, '실시하고자 합니다.');
    s = s.replace(/실시함\.?$/, '실시하고자 합니다.');
    s = s.replace(/운영함\.?$/, '운영하고자 합니다.');
    return s;
  }

  function formatAttachmentsBlock(attachItems) {
    const clean = attachItems
      .map((a) => String(a || '').replace(/^\d+\.\s*/, '').trim())
      .filter(Boolean)
      .map((a) => (/[.]$/.test(a) ? a : `${a}.`));
    if (clean.length === 0) return '';
    if (clean.length === 1) return `붙임  ${clean[0]}  끝.`;
    // '붙임'(전각 2자) + 공백 2칸과 모든 한글 글꼴에서 1. / 2. 세로줄이 정확히 일치하도록 전각 공백 2칸(\u3000\u3000) + 공백 2칸 사용
    return clean.map((item, idx) => {
      const prefix = idx === 0 ? `붙임  ${idx + 1}. ` : `\u3000\u3000  ${idx + 1}. `;
      const suffix = idx === clean.length - 1 ? '  끝.' : '';
      return `${prefix}${item}${suffix}`;
    }).join('\n');
  }

  /**
   * 자유로운 메모 텍스트를 한국 학교 공문 서식(1. 관련: ~호. / 2. 본문 / 가. / 1) / 붙임 및 끝.)으로 자동 변환
   */
  function convertMemoToOfficialFormat(rawMemo, isExternal = false) {
    const school = (persisted.profile && persisted.profile.schoolName) || '○○고등학교';
    const rawLines = String(rawMemo || '').split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l.trim().length > 0);
    if (rawLines.length === 0) return '';

    let relatedLine = '';
    const attachItems = [];
    const mainParagraphs = [];
    const subItems = []; // { text, children: [] }

    const isSubKey = (t) => /^(일시|기간|장소|대상|인원|세부\s*일정|세부\s*내용|주요\s*내용|준비\s*사항|준비물|예산|소요\s*예산|문의|강사|강사명|강의\s*일시|강의\s*장소|강의\s*주제|강사료|협조\s*요청|구입\s*품목|소요\s*금액|예산\s*과목|구입\s*방법|안전\s*대책|발송\s*대상|발송\s*방법)\s*[:：]?/i.test(t);

    for (let i = 0; i < rawLines.length; i++) {
      const t = rawLines[i].trim();

      // 관련 공문 추출
      if (/^(?:1\.\s*)?관련\s*[:：]/i.test(t)) {
        relatedLine = t.replace(/^(?:1\.\s*)?관련\s*[:：]\s*/i, '').trim();
        continue;
      }

      // 붙임 추출
      if (/^붙임\s*[:：]?/i.test(t)) {
        const rest = t.replace(/^붙임\s*[:：]?\s*/i, '').replace(/\s*끝\.?$/, '').trim();
        if (rest) {
          rest.split(/\s*,\s*|\n/).forEach((part) => {
            if (part.trim()) attachItems.push(part.trim());
          });
        }
        // 뒤따르는 번호 붙임 줄도 수집
        while (i + 1 < rawLines.length && /^\d+\.\s*/.test(rawLines[i + 1].trim())) {
          i++;
          attachItems.push(rawLines[i].trim().replace(/\s*끝\.?$/, ''));
        }
        continue;
      }

      // 하위 불릿(- / * / · / 1) 등) → 직전 가. 항목 아래 1) 2) 로 배치
      if (/^(?:[-*·•]|(?:\d+\)))\s+/.test(t)) {
        const childText = t.replace(/^(?:[-*·•]|(?:\d+\)))\s+/, '').trim();
        if (subItems.length > 0) {
          subItems[subItems.length - 1].children.push(childText);
        } else {
          subItems.push({ text: childText, children: [] });
        }
        continue;
      }

      // 이미 가. 나. 로 시작하거나 일시:/장소:/대상: 등 항목 키워드
      if (/^[가-하]\.\s+/.test(t) || isSubKey(t)) {
        const cleanItem = t.replace(/^[가-하]\.\s+/, '').trim();
        subItems.push({ text: cleanItem, children: [] });
        continue;
      }

      // 이미 1. 2. 로 시작하는 일반 문장
      const strippedNum = t.replace(/^\d+\.\s+/, '').replace(/\s*끝\.?$/, '').trim();
      if (subItems.length === 0) {
        mainParagraphs.push(polishSentenceCasualToOfficial(strippedNum));
      } else {
        subItems.push({ text: strippedNum, children: [] });
      }
    }

    const out = [];
    let numIdx = 1;

    if (relatedLine) {
      let rel = relatedLine.replace(/\.+$/, '');
      if (/\(\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\.?\)$/.test(rel) && !rel.endsWith('호')) {
        rel = `${rel}호.`;
      } else if (!rel.endsWith('.') && !rel.endsWith('호.')) {
        rel = `${rel}.`;
      }
      out.push(`${numIdx}. 관련: ${rel}`);
      numIdx++;
    } else if (isExternal && !mainParagraphs.some((p) => p.includes('기원합니다') || p.includes('감사드립니다'))) {
      out.push(`${numIdx}. 귀 기관의 무궁한 발전을 기원합니다.`);
      numIdx++;
    } else if (!isExternal && mainParagraphs.length > 0) {
      // 일반 공문에서 관련이 없으면 기본 관련 공문 예시를 넣지 않고 1. 관련 placeholder 없이 1번부터 시작
      // 단, 사용자가 "관련:"을 명시하면 1. 관련: 으로 배치
    }

    if (mainParagraphs.length === 0) {
      const titleHint = (forms[activeType] && forms[activeType].title) || '해당 업무';
      out.push(`${numIdx}. ${titleHint}을(를) 다음과 같이 추진하고자 합니다.`);
    } else {
      mainParagraphs.forEach((p, idx) => {
        out.push(`${numIdx + idx}. ${p}`);
      });
    }

    subItems.forEach((item, idx) => {
      const h = HANGUL_SEQ[idx] || `${idx + 1}`;
      out.push(`  ${h}. ${item.text}`);
      item.children.forEach((ch, cIdx) => {
        out.push(`    ${cIdx + 1}) ${ch}`);
      });
    });

    const attachBlock = formatAttachmentsBlock(attachItems);
    if (attachBlock) {
      return `${out.join('\n')}\n\n${attachBlock}`;
    }
    if (out.length > 0) {
      out[out.length - 1] = `${out[out.length - 1].replace(/\s*끝\.?$/, '')}  끝.`;
    }
    return out.join('\n');
  }

  // ==================== 핵심 2: [📐 규정 정돈] — 작성 중인 본문을 편람 규정에 맞게 원클릭 정리 ====================
  function normalizeOfficialRules(text) {
    const raw = String(text || '').replace(/\r\n/g, '\n');
    if (!raw.trim()) return '';

    const lines = raw.split('\n');
    const bodyLines = [];
    const attachLines = [];
    let inAttach = false;

    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!trimmed) {
        // 1. 과 2. 사이의 빈 줄은 제거, 본문과 붙임 사이 빈 줄만 유지
        continue;
      }

      if (/^붙임(?:\s|$|[:：])/.test(trimmed)) {
        inAttach = true;
        const after = trimmed.replace(/^붙임\s*[:：]?\s*/, '').replace(/\s*끝\.?$/, '').trim();
        if (after) attachLines.push(after);
        continue;
      }

      if (inAttach) {
        attachLines.push(trimmed.replace(/\s*끝\.?$/, '').trim());
        continue;
      }

      const noEnd = trimmed.replace(/\s*끝\.?$/, '').trim();
      // 1. 관련: ... 날짜 뒤에 호. 보정
      if (/^1\.\s*관련\s*[:：]/.test(noEnd)) {
        let fixed = noEnd.replace(/^1\.\s*관련\s*[:：]\s*/, '1. 관련: ');
        if (/\(\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\.?\)$/.test(fixed)) {
          fixed = `${fixed}호.`;
        } else if (/\(\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\.?\)호$/.test(fixed)) {
          fixed = `${fixed}.`;
        }
        bodyLines.push(fixed);
      } else if (/^\d+\.\s*/.test(noEnd)) {
        bodyLines.push(noEnd.replace(/^(\d+)\.\s*/, '$1. '));
      } else if (/^[가-하]\.\s*/.test(noEnd)) {
        bodyLines.push('  ' + noEnd.replace(/^([가-하])\.\s*/, '$1. '));
      } else if (/^\d+\)\s*/.test(noEnd)) {
        bodyLines.push('    ' + noEnd.replace(/^(\d+)\)\s*/, '$1) '));
      } else if (/^[가-하]\)\s*/.test(noEnd)) {
        bodyLines.push('      ' + noEnd.replace(/^([가-하])\)\s*/, '$1) '));
      } else {
        bodyLines.push(noEnd);
      }
    }

    const attachBlock = formatAttachmentsBlock(attachLines);
    if (attachBlock) {
      return `${bodyLines.join('\n')}\n\n${attachBlock}`;
    }
    if (bodyLines.length > 0) {
      bodyLines[bodyLines.length - 1] = `${bodyLines[bodyLines.length - 1]}  끝.`;
    }
    return bodyLines.join('\n');
  }

  // ==================== 텍스트 / 한글 HTML / DOCX 페이로드 빌더 ====================
  function getCurrentPaperTitle() {
    if (activeType === 'internal' || activeType === 'external') {
      return ($('paperTitle').textContent || forms[activeType].title || '').trim();
    }
    return (forms[activeType].title || '').trim();
  }

  function buildPlainText(opts = {}) {
    const includeDueDate = opts.includeDueDate !== false;
    const prof = persisted.profile || {};
    if (activeType === 'internal' || activeType === 'external') {
      return forms[activeType].renderedBody || convertMemoToOfficialFormat(forms[activeType].memo, activeType === 'external');
    }

    if (activeType === 'pumui') {
      const d = forms.pumui;
      const t = calcPumuiTotals();
      if (opts.forEdufinePumui) {
        // K-에듀파인 품의등록 '* 개요' 전용: 예산과목·납품기한·세부산출내역은 하단 전용 칸에 들어가므로 핵심 개요만 깔끔히 작성
        const brief = [
          `1. 품의 건명: ${d.title || ''}`,
          `2. 지출 사유: ${d.reason || ''}`,
          `3. 소요 금액: ${t.korean}${d.vatIncluded ? ' (부가가치세 포함)' : ` (공급가액 ₩${t.subtotal.toLocaleString('ko-KR')}, 부가세 ₩${t.vat.toLocaleString('ko-KR')})`}`,
        ];
        if (d.note) brief.push(`※ 비고: ${d.note}`);
        brief[brief.length - 1] = `${brief[brief.length - 1]}  끝.`;
        return brief.join('\n');
      }
      const lines = [
        `1. 품의 건명: ${d.title || ''}`,
        `2. 지출 사유: ${d.reason || ''}`,
        `3. 소요 금액: ${t.korean}${d.vatIncluded ? ' (부가가치세 포함)' : ` (공급가액 ₩${t.subtotal.toLocaleString('ko-KR')}, 부가세 ₩${t.vat.toLocaleString('ko-KR')})`}`,
        `4. 예산 과목: ${d.budgetCode || ''}`,
        includeDueDate && d.dueDate ? `5. 납품(집행) 기한: ${d.dueDate}` : '',
        '',
        '【세부 산출 내역】',
      ].filter((v) => v !== '');
      (d.items || []).forEach((it, idx) => {
        const amt = Math.round((Number(it.qty) || 0) * (Number(it.unitPrice) || 0));
        lines.push(`  ${idx + 1}. ${it.name || '품목'}${it.spec ? `(${it.spec})` : ''}: ${Number(it.qty) || 0}${it.unit || '개'} × ${(Number(it.unitPrice) || 0).toLocaleString('ko-KR')}원 = ${amt.toLocaleString('ko-KR')}원${it.note ? ` [${it.note}]` : ''}`);
      });
      if (!d.vatIncluded && t.vat > 0) lines.push(`  ※ 부가가치세(10%): ${t.vat.toLocaleString('ko-KR')}원`);
      lines.push(`  ▶ 합계: ${t.korean}`);
      if (d.note) lines.push('', `※ 비고: ${d.note}`);
      lines.push('  끝.');
      return lines.join('\n');
    }

    const d = forms.plan;
    const isReport = d.subMode === 'report';
    const lines = [
      `[${d.title || (isReport ? '결과보고서' : '운영 계획서')}]`,
      `(${prof.schoolName || '○○고등학교'} ${prof.department || ''})`.trim(),
      '',
      `1. 목적: ${d.purpose || ''}`,
      `2. 일시(기간): ${d.period || ''}`,
      `3. 장소: ${d.place || ''}`,
      `4. 대상: ${d.target || ''}`,
      '5. 세부 추진 내용',
    ];
    (d.schedule || []).forEach((s, idx) => {
      lines.push(`  ${idx + 1}) [${s.time || ''}] ${s.content || ''}${s.owner ? ` (담당: ${s.owner})` : ''}`);
    });
    let nextNum = 6;
    if (d.budgetSummary) lines.push(`${nextNum++}. ${isReport ? '예산 집행 내역' : '소요 예산'}: ${d.budgetSummary}`);
    if (d.effectOrResult) lines.push(`${nextNum++}. ${isReport ? '추진 결과 및 성과' : '기대 효과'}: ${d.effectOrResult}`);
    if (d.nextSteps) lines.push(`${nextNum++}. ${isReport ? '개선점 및 향후 계획' : '향후 추진 일정'}: ${d.nextSteps}`);
    lines.push('  끝.');
    return lines.join('\n');
  }

  function buildPlanEdufineParts() {
    const d = forms.plan;
    const isReport = d.subMode === 'report';
    const beforeLines = [
      `1. 목적: ${d.purpose || ''}`,
      `2. 일시(기간): ${d.period || ''}`,
      `3. 장소: ${d.place || ''}`,
      `4. 대상: ${d.target || ''}`,
      '5. 세부 추진 내용',
    ];
    const validSched = (d.schedule || []).filter((s) => String(s.time || s.content || s.owner || '').trim());
    const table = validSched.length > 0
      ? {
        type: 'table',
        headers: ['일시 / 차시', '세부 내용', '담당'],
        rows: validSched.map((s) => [
          String(s.time || '').trim(),
          String(s.content || '').trim(),
          String(s.owner || '').trim(),
        ]),
        colRatios: [0.24, 0.58, 0.18],
        alignments: ['center', 'left', 'center'],
      }
      : null;
    const afterLines = [];
    let nextNum = 6;
    if (d.budgetSummary) afterLines.push(`${nextNum++}. ${isReport ? '예산 집행 내역' : '소요 예산'}: ${d.budgetSummary}`);
    if (d.effectOrResult) afterLines.push(`${nextNum++}. ${isReport ? '추진 결과 및 성과' : '기대 효과'}: ${d.effectOrResult}`);
    if (d.nextSteps) afterLines.push(`${nextNum++}. ${isReport ? '개선점 및 향후 계획' : '향후 추진 일정'}: ${d.nextSteps}`);
    afterLines.push('  끝.');
    return {
      beforeText: beforeLines.join('\n'),
      table,
      afterText: afterLines.join('\n'),
    };
  }

  function buildEdufineBodyBlocks(target) {
    if (target !== 'draft' || activeType !== 'plan') return null;
    const parts = buildPlanEdufineParts();
    if (!parts.table) return null;
    return [
      { type: 'text', text: parts.beforeText },
      parts.table,
      { type: 'text', text: parts.afterText },
    ];
  }

  function buildPlanDraftHwpHtml() {
    const parts = buildPlanEdufineParts();
    const tdBase = 'border:1px solid #666;padding:5px 8px;font-size:10pt;';
    const thBase = 'border:1px solid #666;padding:5px 8px;font-size:10pt;background:#e8f4f2;font-weight:bold;text-align:center;';
    const tableHtml = parts.table
      ? `<table style="width:100%;border-collapse:collapse;margin:6px 0 8px;"><thead><tr><th style="${thBase}width:24%;">일시 / 차시</th><th style="${thBase}width:58%;">세부 내용</th><th style="${thBase}width:18%;">담당</th></tr></thead><tbody>${parts.table.rows.map((r) => `<tr><td style="${tdBase}text-align:center;">${escHtml(r[0])}</td><td style="${tdBase}">${escHtml(r[1])}</td><td style="${tdBase}text-align:center;">${escHtml(r[2])}</td></tr>`).join('')}</tbody></table>`
      : '';
    return `<div style="font-family:'맑은 고딕',Malgun Gothic,sans-serif;font-size:10.5pt;line-height:1.75;color:#111;">${textToHwpParagraphs(parts.beforeText)}${tableHtml}${textToHwpParagraphs(parts.afterText)}</div>`;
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
    const prof = persisted.profile || {};
    const school = escHtml(prof.schoolName || '○○고등학교');
    const authorLine = [prof.department, prof.authorRole, prof.authorName].filter(Boolean).join(' ');
    const wrap = (inner) => `<div style="font-family:'맑은 고딕',Malgun Gothic,sans-serif;font-size:10.5pt;line-height:1.75;color:#111;">${inner}</div>`;
    const tdBase = 'border:1px solid #666;padding:5px 8px;font-size:10pt;';
    const thBase = 'border:1px solid #666;padding:5px 8px;font-size:10pt;background:#eff6ff;font-weight:bold;text-align:center;';

    if (activeType === 'internal' || activeType === 'external') {
      const d = forms[activeType];
      const body = buildPlainText();
      const isExt = activeType === 'external';
      const metaRows = [
        `<tr><th style="${thBase}width:90px;">수 신</th><td style="${tdBase}">${escHtml(d.receiver || '내부결재')}</td></tr>`,
        isExt && d.via ? `<tr><th style="${thBase}">경 유</th><td style="${tdBase}">${escHtml(d.via)}</td></tr>` : '',
        `<tr><th style="${thBase}">제 목</th><td style="${tdBase}font-weight:bold;">${escHtml(getCurrentPaperTitle())}</td></tr>`,
      ].filter(Boolean).join('');
      const footer = isExt
        ? `<p style="text-align:center;font-size:14pt;font-weight:bold;letter-spacing:4px;margin-top:24px;">${school}장</p>`
          + `<p style="font-size:9pt;color:#444;border-top:1px solid #999;padding-top:6px;margin-top:14px;">기안자: ${escHtml(authorLine)} | 시행일자: ${formatTodayKorean()}${prof.phone ? ` | 전화: ${escHtml(prof.phone)}` : ''}</p>`
        : `<p style="font-size:9pt;color:#444;border-top:1px solid #999;padding-top:6px;margin-top:16px;">기안자: ${escHtml(authorLine)} | 기안일자: ${formatTodayKorean()}</p>`;
      return wrap(`<h2 style="text-align:center;font-size:15pt;letter-spacing:3px;margin:0 0 10px;">${school}</h2><table style="width:100%;border-collapse:collapse;margin-bottom:14px;">${metaRows}</table>${textToHwpParagraphs(body)}${footer}`);
    }

    if (activeType === 'pumui') {
      const d = forms.pumui;
      const t = calcPumuiTotals();
      const rowsHtml = (d.items || []).map((it, idx) => {
        const amt = Math.round((Number(it.qty) || 0) * (Number(it.unitPrice) || 0));
        return `<tr><td style="${tdBase}text-align:center;">${idx + 1}</td><td style="${tdBase}">${escHtml(it.name || '')}</td><td style="${tdBase}">${escHtml(it.spec || '')}</td><td style="${tdBase}text-align:center;">${escHtml(it.unit || '개')}</td><td style="${tdBase}text-align:right;">${(Number(it.qty) || 0).toLocaleString('ko-KR')}</td><td style="${tdBase}text-align:right;">${(Number(it.unitPrice) || 0).toLocaleString('ko-KR')}</td><td style="${tdBase}text-align:right;font-weight:bold;">${amt.toLocaleString('ko-KR')}</td><td style="${tdBase}">${escHtml(it.note || '')}</td></tr>`;
      }).join('');
      const vatRow = !d.vatIncluded ? `<tr><td colspan="6" style="${tdBase}text-align:center;background:#f8fafc;">부가가치세 (10%)</td><td style="${tdBase}text-align:right;font-weight:bold;">${t.vat.toLocaleString('ko-KR')}</td><td style="${tdBase}">별도</td></tr>` : '';
      const totalRow = `<tr><td colspan="6" style="${tdBase}text-align:center;background:#eff6ff;font-weight:bold;">합 계 (${d.vatIncluded ? 'VAT 포함' : 'VAT 별도'})</td><td style="${tdBase}text-align:right;background:#eff6ff;font-weight:bold;">${t.total.toLocaleString('ko-KR')}</td><td style="${tdBase}background:#eff6ff;font-weight:bold;">${escHtml(t.korean)}</td></tr>`;
      return wrap(`<h2 style="text-align:center;font-size:15pt;margin:0 0 10px;">지 출 품 의 서 (${school})</h2><table style="width:100%;border-collapse:collapse;margin-bottom:12px;"><tr><th style="${thBase}width:100px;">품의 제목</th><td style="${tdBase}font-weight:bold;">${escHtml(d.title || '')}</td></tr><tr><th style="${thBase}">품의 금액</th><td style="${tdBase}font-weight:bold;color:#1e3a8a;">${escHtml(t.korean)}</td></tr><tr><th style="${thBase}">예산 과목</th><td style="${tdBase}">${escHtml(d.budgetCode || '')}</td></tr><tr><th style="${thBase}">지출 사유</th><td style="${tdBase}">${escHtml(d.reason || '')}</td></tr></table><table style="width:100%;border-collapse:collapse;"><thead><tr><th style="${thBase}">연번</th><th style="${thBase}">품목명</th><th style="${thBase}">규격</th><th style="${thBase}">단위</th><th style="${thBase}">수량</th><th style="${thBase}">단가</th><th style="${thBase}">금액</th><th style="${thBase}">비고</th></tr></thead><tbody>${rowsHtml}${vatRow}${totalRow}</tbody></table>${d.note ? `<p style="margin-top:10px;">※ 비고: ${escHtml(d.note)}</p>` : ''}`);
    }

    const d = forms.plan;
    const isReport = d.subMode === 'report';
    const schedRows = (d.schedule || []).map((s) => `<tr><td style="${tdBase}text-align:center;width:120px;">${escHtml(s.time || '')}</td><td style="${tdBase}">${escHtml(s.content || '')}</td><td style="${tdBase}text-align:center;width:90px;">${escHtml(s.owner || '')}</td></tr>`).join('');
    return wrap(`<h2 style="text-align:center;font-size:15pt;margin:0 0 12px;">${escHtml(d.title || (isReport ? '결과보고서' : '운영 계획서'))}</h2><table style="width:100%;border-collapse:collapse;margin-bottom:12px;"><tr><th style="${thBase}width:95px;">목 적</th><td style="${tdBase}">${escHtml(d.purpose || '')}</td></tr><tr><th style="${thBase}">일시(기간)</th><td style="${tdBase}">${escHtml(d.period || '')}</td></tr><tr><th style="${thBase}">장 소</th><td style="${tdBase}">${escHtml(d.place || '')}</td></tr><tr><th style="${thBase}">대 상</th><td style="${tdBase}">${escHtml(d.target || '')}</td></tr></table><p style="font-weight:bold;">■ 세부 추진 내용</p><table style="width:100%;border-collapse:collapse;margin-bottom:12px;"><thead><tr><th style="${thBase}">일시 / 차시</th><th style="${thBase}">세부 내용</th><th style="${thBase}">담당</th></tr></thead><tbody>${schedRows}</tbody></table>${d.budgetSummary ? `<p><strong>■ ${isReport ? '예산 집행 내역' : '소요 예산'}:</strong> ${escHtml(d.budgetSummary)}</p>` : ''}${d.effectOrResult ? `<p><strong>■ ${isReport ? '추진 결과 및 성과' : '기대 효과'}:</strong> ${escHtml(d.effectOrResult)}</p>` : ''}${d.nextSteps ? `<p><strong>■ ${isReport ? '개선점 및 향후 계획' : '향후 추진 일정'}:</strong> ${escHtml(d.nextSteps)}</p>` : ''}`);
  }

  function buildDocxPayload() {
    const prof = persisted.profile || {};
    const school = prof.schoolName || '○○고등학교';
    const authorLine = [prof.department, prof.authorRole, prof.authorName].filter(Boolean).join(' ');

    if (activeType === 'internal' || activeType === 'external') {
      const d = forms[activeType];
      const isExt = activeType === 'external';
      const title = getCurrentPaperTitle() || '공문서';
      const body = buildPlainText();
      return {
        schoolName: school,
        title,
        docType: activeType,
        metaRows: [
          ['수  신', d.receiver || '내부결재'],
          ...(isExt && d.via ? [['경  유', d.via]] : []),
          ['제  목', title],
        ],
        bodyLines: body.split(/\r?\n/),
        footerLines: [
          ...(isExt ? [{ text: `${school}장`, bold: true, size: 30, align: 'center', spaceBefore: 200, spaceAfter: 120 }] : []),
          { text: `기안자: ${authorLine || '-'}   |   시행일자: ${formatTodayKorean()}${prof.phone ? `   |   전화: ${prof.phone}` : ''}`, size: 17, color: '475569', spaceBefore: 160 },
        ],
      };
    }

    if (activeType === 'pumui') {
      const d = forms.pumui;
      const t = calcPumuiTotals();
      const rows = (d.items || []).map((it, idx) => {
        const amt = Math.round((Number(it.qty) || 0) * (Number(it.unitPrice) || 0));
        return [String(idx + 1), it.name || '', it.spec || '', it.unit || '개', (Number(it.qty) || 0).toLocaleString('ko-KR'), (Number(it.unitPrice) || 0).toLocaleString('ko-KR'), amt.toLocaleString('ko-KR'), it.note || ''];
      });
      if (!d.vatIncluded && t.vat > 0) rows.push(['', '부가가치세 (10%)', '', '', '', '', t.vat.toLocaleString('ko-KR'), '별도']);
      rows.push({ __total: true, cells: ['합계', t.korean, '', '', '', '', t.total.toLocaleString('ko-KR'), d.vatIncluded ? 'VAT포함' : 'VAT별도'] });
      return {
        schoolName: `지 출 품 의 서 (${school})`,
        title: d.title || '지출품의서',
        docType: 'pumui',
        metaRows: [['품의 제목', d.title || ''], ['품의 금액', `${t.korean}${d.vatIncluded ? ' (VAT 포함)' : ' (VAT 별도)'}`], ['예산 과목', d.budgetCode || ''], ['지출 사유', d.reason || '']],
        bodyLines: ['■ 세부 산출 내역'],
        table: { headers: ['연번', '품목명', '규격', '단위', '수량', '단가(원)', '금액(원)', '비고'], rows, colWidths: [620, 2000, 1300, 620, 680, 1200, 1340, 1600], alignments: ['center', 'left', 'left', 'center', 'right', 'right', 'right', 'left'] },
        footerLines: [...(d.note ? [{ text: `※ 비고: ${d.note}`, size: 19, spaceBefore: 100 }] : []), { text: `담당자: ${authorLine || '-'}   |   작성일자: ${formatTodayKorean()}`, size: 17, color: '475569', spaceBefore: 140 }],
      };
    }

    const d = forms.plan;
    const isReport = d.subMode === 'report';
    return {
      schoolName: `${school} ${prof.department || ''}`.trim(),
      title: d.title || (isReport ? '결과보고서' : '운영 계획서'),
      docType: 'plan',
      metaRows: [['문 서 명', d.title || ''], ['목    적', d.purpose || ''], ['일시/기간', d.period || ''], ['장    소', d.place || ''], ['대    상', d.target || '']],
      bodyLines: ['■ 세부 추진 내용'],
      table: { headers: ['일시 / 차시', '세부 추진 내용', '담당'], rows: (d.schedule || []).map((s) => [s.time || '', s.content || '', s.owner || '']), colWidths: [2000, 5760, 1600], alignments: ['center', 'left', 'center'] },
      footerLines: [
        ...(d.budgetSummary ? [{ text: `■ ${isReport ? '예산 집행 내역' : '소요 예산'}: ${d.budgetSummary}`, size: 20, spaceBefore: 80 }] : []),
        ...(d.effectOrResult ? [{ text: `■ ${isReport ? '추진 결과 및 성과' : '기대 효과'}: ${d.effectOrResult}`, size: 20, spaceBefore: 60 }] : []),
        ...(d.nextSteps ? [{ text: `■ ${isReport ? '개선점 및 향후 계획' : '향후 추진 일정'}: ${d.nextSteps}`, size: 20, spaceBefore: 60 }] : []),
      ],
    };
  }

  // ==================== UI 렌더링 ====================
  function renderHeaderStatus() {
    const p = persisted.profile || {};
    const parts = [p.schoolName, p.department, p.authorName].filter(Boolean);
    if ($('drawerSchoolTag')) {
      $('drawerSchoolTag').textContent = parts.length > 0 ? parts.join(' · ') : '프로필 미설정';
    }
    $('savedCountBadge').textContent = String((persisted.savedTemplates || []).length);
    const hasKey = Boolean((persisted.geminiApiKey || '').trim());
    $('aiStatusDot').classList.toggle('on', hasKey);
    const pill = $('chatStatusPill');
    if (pill) {
      pill.textContent = hasKey ? 'AI 연결' : '키 없이 규칙';
      pill.classList.toggle('offline', !hasKey);
    }
    const banner = $('chatApiBanner');
    const bannerText = $('chatApiBannerText');
    const bannerBtn = $('btnChatOpenAi');
    if (banner && bannerText && bannerBtn) {
      banner.classList.toggle('connected', hasKey);
      if (hasKey) {
        const mdlLabel = (!persisted.geminiModel || persisted.geminiModel === 'auto') ? '자동 최신 Gemini' : persisted.geminiModel;
        bannerText.textContent = `✨ Gemini AI 연결됨 (${mdlLabel}) — 자유 대화로 공문을 수정할 수 있습니다`;
        bannerBtn.textContent = '⚙ 모델 변경';
      } else {
        bannerText.textContent = '🔑 빠른 수정은 바로 가능 · 자유 AI 대화는 Gemini API 키 연결';
        bannerBtn.textContent = '🔑 API 키 연결';
      }
    }
  }

  function switchDrawerPanel(panel) {
    const isChat = panel === 'chat';
    $('panelCompose').classList.toggle('hidden', isChat);
    $('panelChat').classList.toggle('hidden', !isChat);
    $('btnPanelCompose').classList.toggle('active', !isChat);
    $('btnPanelChat').classList.toggle('active', isChat);
    $('btnPanelCompose').setAttribute('aria-selected', String(!isChat));
    $('btnPanelChat').setAttribute('aria-selected', String(isChat));
    if (isChat && $('chatInput')) $('chatInput').focus();
  }

  function renderModeSection() {
    const meta = MODE_META[activeType] || MODE_META.internal;
    $('activeModeBadge').textContent = meta.badge;
    $('activeModeDesc').textContent = meta.desc;
    $('inputCardTitle').textContent = meta.cardTitle;
    $('btnGenerateDraft').textContent = meta.cta;

    const nav = $('docTypeTabs');
    nav.innerHTML = '';
    const railItems = {
      internal: { ico: '📄', lbl: '공문' },
      pumui: { ico: '💰', lbl: '품의' },
      plan: { ico: '📋', lbl: '계획' },
      external: { ico: '📮', lbl: '대외' },
    };
    docTypes.forEach((dt) => {
      const item = railItems[dt.id] || { ico: dt.icon || '📄', lbl: dt.shortName };
      const btn = document.createElement('button');
      btn.className = `dm-tab-btn${dt.id === activeType ? ' active' : ''}`;
      btn.title = dt.name;
      btn.innerHTML = `<span class="tab-ico">${item.ico}</span><span class="tab-lbl">${escHtml(item.lbl)}</span>`;
      btn.addEventListener('click', () => {
        activeType = dt.id;
        renderModeSection();
        renderForm();
        renderPaper();
      });
      nav.appendChild(btn);
    });

    const wrap = $('presetChips');
    wrap.innerHTML = '';
    (presets[activeType] || []).forEach((p) => {
      const chip = document.createElement('button');
      chip.className = 'dm-chip';
      chip.textContent = p.name;
      chip.addEventListener('click', () => {
        applyPreset(activeType, p);
        showToast(`'${p.name}' 프리셋을 불러왔습니다.`, 'success');
      });
      wrap.appendChild(chip);
    });
  }

  function presetToMemo(p) {
    const parts = [];
    const bodyStr = String(p.body || '').trim();
    if (p.related && !/^1\.\s*관련\s*[:：]/.test(bodyStr)) {
      parts.push(`관련: ${p.related}`);
    }
    if (bodyStr) parts.push(bodyStr);
    if (p.attachments) parts.push(`붙임: ${p.attachments.replace(/\n/g, ', ')}`);
    return parts.join('\n');
  }

  function applyPreset(type, p) {
    if (type === 'internal' || type === 'external') {
      const rawBody = p.renderedBody || normalizeOfficialRules(`${p.body || ''}${p.attachments ? `\n\n붙임  ${p.attachments}` : ''}`);
      forms[type] = {
        title: p.title || '',
        receiver: p.receiver || (type === 'internal' ? '내부결재' : '수신처 기관장 귀하'),
        via: p.via || '',
        memo: p.memo || presetToMemo(p),
        renderedBody: rawBody,
      };
    } else if (type === 'pumui') {
      forms.pumui = {
        aiMemo: p.aiMemo || '',
        title: p.title || '',
        budgetCode: p.budgetCode || '',
        reason: p.reason || '',
        dueDate: p.dueDate || '',
        vatIncluded: p.vatIncluded !== false,
        items: Array.isArray(p.items) ? p.items.map((x) => ({ ...x })) : [],
        note: p.note || '',
      };
    } else if (type === 'plan') {
      forms.plan = {
        aiMemo: p.aiMemo || '',
        subMode: p.subMode === 'report' ? 'report' : 'plan',
        title: p.title || '',
        purpose: p.purpose || '',
        period: p.period || '',
        place: p.place || '',
        target: p.target || '',
        schedule: Array.isArray(p.schedule) ? p.schedule.map((x) => ({ ...x })) : [],
        budgetSummary: p.budgetSummary || '',
        effectOrResult: p.effectOrResult || '',
        nextSteps: p.nextSteps || '',
      };
    }
    renderForm();
    renderPaper();
  }

  function renderForm() {
    const box = $('formContainer');
    if (activeType === 'internal' || activeType === 'external') {
      const d = forms[activeType];
      const isExt = activeType === 'external';
      box.innerHTML = `
        ${isExt ? `
          <div class="dm-grid-2">
            <label class="dm-field"><span>수신처</span><input type="text" id="fldReceiver" class="dm-input" value="${escHtml(d.receiver)}" placeholder="예: ○○기관장 귀하" /></label>
            <label class="dm-field"><span>경유 (선택)</span><input type="text" id="fldVia" class="dm-input" value="${escHtml(d.via)}" placeholder="예: ○○과장" /></label>
          </div>
        ` : ''}
        <label class="dm-field">
          <span>공문 제목</span>
          <input type="text" id="fldTitle" class="dm-input" value="${escHtml(d.title)}" placeholder="예: 2026학년도 교직원 심폐소생술 연수 실시 안내" />
        </label>
        <label class="dm-field grow">
          <span>본문 대략적인 내용 (메모형태로 자유롭게)</span>
          <textarea id="fldMemo" class="dm-textarea" placeholder="관련: ○○고등학교-1234(2026. 12. 1.)&#10;일시: 2026. 12. 18.(금) 15:30 ~ 17:30&#10;장소: 본교 시청각실&#10;세부 일정&#10;- 기본 이론(40분)&#10;- 실습(80분)&#10;붙임: 세부 계획 1부">${escHtml(d.memo)}</textarea>
        </label>
      `;

      $('fldTitle').addEventListener('input', (e) => {
        forms[activeType].title = e.target.value;
        $('paperTitle').textContent = e.target.value;
      });
      $('fldMemo').addEventListener('input', (e) => {
        forms[activeType].memo = e.target.value;
      });
      if (isExt) {
        $('fldReceiver').addEventListener('input', (e) => { forms.external.receiver = e.target.value; renderPaperFooter(); });
        $('fldVia').addEventListener('input', (e) => { forms.external.via = e.target.value; renderPaperFooter(); });
      }
      return;
    }

    if (activeType === 'pumui') {
      const d = forms.pumui;
      const t = calcPumuiTotals();
      box.innerHTML = `
        <label class="dm-field">
          <span>✨ AI 요청 메모 (한 줄만 적고 아래 생성 버튼을 누르면 품목표까지 자동 작성)</span>
          <input type="text" id="fldPumuiAiMemo" class="dm-input" value="${escHtml(d.aiMemo || '')}" placeholder="예: 음악수업용 오선지 5권, 리코더 10개, 총 20만원 이내 품의서 작성해줘" />
        </label>
        <label class="dm-field"><span>품의 제목 (건명)</span><input type="text" id="fldPumuiTitle" class="dm-input" value="${escHtml(d.title)}" /></label>
        <div class="dm-grid-2">
          <label class="dm-field"><span>예산 과목</span><input type="text" id="fldBudgetCode" class="dm-input" value="${escHtml(d.budgetCode)}" /></label>
          <label class="dm-field"><span>납품 / 집행 기한</span><input type="date" id="fldDueDate" class="dm-input" value="${escHtml(d.dueDate)}" /></label>
        </div>
        <label class="dm-field"><span>지출 사유</span><input type="text" id="fldReason" class="dm-input" value="${escHtml(d.reason)}" /></label>
        <div class="dm-card-head" style="margin:6px 0 4px;">
          <span style="font-size:11.5px;font-weight:800;color:#334155;">🧮 산출 내역 품목표</span>
          <div style="display:flex;align-items:center;gap:8px;">
            <label class="dm-checkbox-row"><input type="checkbox" id="chkVatInc" ${d.vatIncluded ? 'checked' : ''} /> VAT 포함</label>
            <button type="button" class="dm-mini-btn soft-blue" id="btnAddItem">+ 품목 추가</button>
          </div>
        </div>
        <div class="dm-items-wrap">
          <table class="dm-items-table">
            <thead><tr><th style="width:24%;">품목명</th><th style="width:16%;">규격</th><th style="width:9%;">단위</th><th style="width:10%;">수량</th><th style="width:15%;">단가</th><th style="width:14%;">금액</th><th style="width:9%;">비고</th><th style="width:3%;"></th></tr></thead>
            <tbody id="pumuiItemsBody"></tbody>
          </table>
        </div>
        <div class="dm-total-banner">
          <div>
            <div class="dm-total-korean" id="pumuiTotalKorean">${escHtml(t.korean)}</div>
            <div class="dm-total-meta" id="pumuiTotalMeta">${d.vatIncluded ? '부가가치세 포함 합계' : `공급가액 ₩${t.subtotal.toLocaleString('ko-KR')} + 부가세 ₩${t.vat.toLocaleString('ko-KR')}`}</div>
          </div>
          <span style="font-size:11px;font-weight:800;color:#1d4ed8;">총 ${(d.items || []).length}종</span>
        </div>
        <label class="dm-field"><span>검수 · 계약 비고</span><input type="text" id="fldPumuiNote" class="dm-input" value="${escHtml(d.note)}" /></label>
      `;

      $('fldPumuiAiMemo').addEventListener('input', (e) => { forms.pumui.aiMemo = e.target.value; });
      const bindP = (id, key) => $(id).addEventListener('input', (e) => { forms.pumui[key] = e.target.value; renderPaper(); });
      bindP('fldPumuiTitle', 'title');
      bindP('fldBudgetCode', 'budgetCode');
      bindP('fldDueDate', 'dueDate');
      bindP('fldReason', 'reason');
      bindP('fldPumuiNote', 'note');
      $('chkVatInc').addEventListener('change', (e) => { forms.pumui.vatIncluded = Boolean(e.target.checked); updatePumuiTotalBanner(); renderPaper(); });
      $('btnAddItem').addEventListener('click', () => { forms.pumui.items.push({ name: '', spec: '', unit: '개', qty: 1, unitPrice: 0, note: '' }); renderPumuiRows(); updatePumuiTotalBanner(); renderPaper(); });
      renderPumuiRows();
      return;
    }

    const d = forms.plan;
    const isReport = d.subMode === 'report';
    box.innerHTML = `
      <div class="dm-card-head" style="margin-bottom:6px;">
        <span style="font-size:11.5px;font-weight:800;color:#334155;">문서 성격</span>
        <div class="dm-seg-group">
          <button type="button" class="dm-seg-btn ${!isReport ? 'active' : ''}" id="btnSubPlan">📌 계획서</button>
          <button type="button" class="dm-seg-btn ${isReport ? 'active' : ''}" id="btnSubReport">✅ 결과보고서</button>
        </div>
      </div>
      <label class="dm-field">
        <span>✨ AI 요청 메모 (한 줄만 적고 아래 생성 버튼을 누르면 세부 일정표까지 자동 작성)</span>
        <input type="text" id="fldPlanAiMemo" class="dm-input" value="${escHtml(d.aiMemo || '')}" placeholder="예: 1·2학년 80명 대상 2학기 교내 독서토론 한마당 3시간 운영 계획서 만들어줘" />
      </label>
      <label class="dm-field"><span>제목</span><input type="text" id="fldPlanTitle" class="dm-input" value="${escHtml(d.title)}" /></label>
      <label class="dm-field"><span>추진 목적</span><input type="text" id="fldPlanPurpose" class="dm-input" value="${escHtml(d.purpose)}" /></label>
      <div class="dm-grid-3">
        <label class="dm-field"><span>일시/기간</span><input type="text" id="fldPlanPeriod" class="dm-input" value="${escHtml(d.period)}" /></label>
        <label class="dm-field"><span>장소</span><input type="text" id="fldPlanPlace" class="dm-input" value="${escHtml(d.place)}" /></label>
        <label class="dm-field"><span>대상</span><input type="text" id="fldPlanTarget" class="dm-input" value="${escHtml(d.target)}" /></label>
      </div>
      <div class="dm-card-head" style="margin:4px 0;">
        <span style="font-size:11.5px;font-weight:800;color:#334155;">🗓 세부 일정</span>
        <button type="button" class="dm-mini-btn soft-blue" id="btnAddSched">+ 일정 추가</button>
      </div>
      <div class="dm-items-wrap">
        <table class="dm-items-table">
          <thead><tr><th style="width:24%;">시간/차시</th><th style="width:54%;">세부 내용</th><th style="width:17%;">담당</th><th style="width:5%;"></th></tr></thead>
          <tbody id="planSchedBody"></tbody>
        </table>
      </div>
      <label class="dm-field"><span>${isReport ? '예산 집행 내역' : '소요 예산'}</span><input type="text" id="fldPlanBudget" class="dm-input" value="${escHtml(d.budgetSummary)}" /></label>
      <div class="dm-grid-2">
        <label class="dm-field"><span>${isReport ? '추진 결과' : '기대 효과'}</span><textarea id="fldPlanEffect" class="dm-textarea sm">${escHtml(d.effectOrResult)}</textarea></label>
        <label class="dm-field"><span>${isReport ? '개선점·향후 계획' : '향후 일정'}</span><textarea id="fldPlanNext" class="dm-textarea sm">${escHtml(d.nextSteps)}</textarea></label>
      </div>
    `;
    $('btnSubPlan').addEventListener('click', () => { forms.plan.subMode = 'plan'; renderForm(); renderPaper(); });
    $('btnSubReport').addEventListener('click', () => { forms.plan.subMode = 'report'; renderForm(); renderPaper(); });
    $('fldPlanAiMemo').addEventListener('input', (e) => { forms.plan.aiMemo = e.target.value; });
    const bindPl = (id, key) => $(id).addEventListener('input', (e) => { forms.plan[key] = e.target.value; renderPaper(); });
    bindPl('fldPlanTitle', 'title');
    bindPl('fldPlanPurpose', 'purpose');
    bindPl('fldPlanPeriod', 'period');
    bindPl('fldPlanPlace', 'place');
    bindPl('fldPlanTarget', 'target');
    bindPl('fldPlanBudget', 'budgetSummary');
    bindPl('fldPlanEffect', 'effectOrResult');
    bindPl('fldPlanNext', 'nextSteps');
    $('btnAddSched').addEventListener('click', () => { forms.plan.schedule.push({ time: '', content: '', owner: '' }); renderPlanRows(); renderPaper(); });
    renderPlanRows();
  }

  function updatePumuiTotalBanner() {
    const t = calcPumuiTotals();
    if ($('pumuiTotalKorean')) $('pumuiTotalKorean').textContent = t.korean;
    if ($('pumuiTotalMeta')) {
      $('pumuiTotalMeta').textContent = forms.pumui.vatIncluded
        ? '부가가치세 포함 합계'
        : `공급가액 ₩${t.subtotal.toLocaleString('ko-KR')} + 부가세 ₩${t.vat.toLocaleString('ko-KR')}`;
    }
  }

  function renderPumuiRows() {
    const tbody = $('pumuiItemsBody');
    if (!tbody) return;
    tbody.innerHTML = '';
    (forms.pumui.items || []).forEach((it, idx) => {
      const tr = document.createElement('tr');
      const amt = Math.round((Number(it.qty) || 0) * (Number(it.unitPrice) || 0));
      tr.innerHTML = `
        <td><input type="text" data-k="name" value="${escHtml(it.name || '')}" /></td>
        <td><input type="text" data-k="spec" value="${escHtml(it.spec || '')}" /></td>
        <td><input type="text" data-k="unit" value="${escHtml(it.unit || '개')}" /></td>
        <td><input type="number" class="num" data-k="qty" min="0" value="${Number(it.qty) || 0}" /></td>
        <td><input type="number" class="num" data-k="unitPrice" min="0" step="100" value="${Number(it.unitPrice) || 0}" /></td>
        <td class="amt">${amt.toLocaleString('ko-KR')}</td>
        <td><input type="text" data-k="note" value="${escHtml(it.note || '')}" /></td>
        <td><button type="button" class="dm-del-row-btn">✕</button></td>
      `;
      const amtCell = tr.querySelector('.amt');
      tr.querySelectorAll('input').forEach((inp) => {
        inp.addEventListener('input', () => {
          const k = inp.dataset.k;
          it[k] = (k === 'qty' || k === 'unitPrice') ? Number(inp.value) || 0 : inp.value;
          amtCell.textContent = Math.round((Number(it.qty) || 0) * (Number(it.unitPrice) || 0)).toLocaleString('ko-KR');
          updatePumuiTotalBanner();
          renderPaper();
        });
      });
      tr.querySelector('.dm-del-row-btn').addEventListener('click', () => {
        forms.pumui.items.splice(idx, 1);
        renderPumuiRows();
        updatePumuiTotalBanner();
        renderPaper();
      });
      tbody.appendChild(tr);
    });
  }

  function renderPlanRows() {
    const tbody = $('planSchedBody');
    if (!tbody) return;
    tbody.innerHTML = '';
    (forms.plan.schedule || []).forEach((s, idx) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><input type="text" data-k="time" value="${escHtml(s.time || '')}" /></td>
        <td><input type="text" data-k="content" value="${escHtml(s.content || '')}" /></td>
        <td><input type="text" data-k="owner" value="${escHtml(s.owner || '')}" /></td>
        <td><button type="button" class="dm-del-row-btn">✕</button></td>
      `;
      tr.querySelectorAll('input').forEach((inp) => {
        inp.addEventListener('input', () => { s[inp.dataset.k] = inp.value; renderPaper(); });
      });
      tr.querySelector('.dm-del-row-btn').addEventListener('click', () => {
        forms.plan.schedule.splice(idx, 1);
        renderPlanRows();
        renderPaper();
      });
      tbody.appendChild(tr);
    });
  }

  function renderPaperFooter() {
    const prof = persisted.profile || {};
    const school = prof.schoolName || '○○고등학교';
    const author = [prof.department, prof.authorRole, prof.authorName].filter(Boolean).join(' ') || '담당자';
    const extra = activeType === 'external'
      ? `<span>수신: ${escHtml(forms.external.receiver || '수신처')} · 발신: ${escHtml(school)}장</span>`
      : `<span>${escHtml(school)} · ${escHtml(author)}</span>`;
    $('paperFooterLine').innerHTML = `${extra}<span>${formatTodayKorean()}</span>`;
  }

  function renderPaper() {
    $('paperTitle').textContent = forms[activeType].title || '';
    const isTextEditable = activeType === 'internal' || activeType === 'external';
    $('paperBodyWrap').classList.toggle('hidden', !isTextEditable);
    $('paperRichWrap').classList.toggle('hidden', isTextEditable);

    if (isTextEditable) {
      $('paperBodyWrap').textContent = forms[activeType].renderedBody || '';
    } else if (activeType === 'pumui') {
      const d = forms.pumui;
      const t = calcPumuiTotals();
      const rowsHtml = (d.items || []).map((it, idx) => {
        const amt = Math.round((Number(it.qty) || 0) * (Number(it.unitPrice) || 0));
        return `<tr><td class="center">${idx + 1}</td><td>${escHtml(it.name || '')}</td><td>${escHtml(it.spec || '')}</td><td class="center">${escHtml(it.unit || '개')}</td><td class="num">${(Number(it.qty) || 0).toLocaleString('ko-KR')}</td><td class="num">${(Number(it.unitPrice) || 0).toLocaleString('ko-KR')}</td><td class="num"><strong>${amt.toLocaleString('ko-KR')}</strong></td><td>${escHtml(it.note || '')}</td></tr>`;
      }).join('');
      const vatRow = !d.vatIncluded ? `<tr><td colspan="6" class="center">부가가치세 (10%)</td><td class="num">${t.vat.toLocaleString('ko-KR')}</td><td>별도</td></tr>` : '';
      $('paperRichWrap').innerHTML = `
        <table class="a4-meta-table">
          <tr><th>품의 금액</th><td style="color:#1e3a8a;font-weight:900;">${escHtml(t.korean)}</td></tr>
          <tr><th>예산 과목</th><td>${escHtml(d.budgetCode || '-')}</td></tr>
          <tr><th>지출 사유</th><td>${escHtml(d.reason || '-')}</td></tr>
          ${d.dueDate ? `<tr><th>집행 기한</th><td>${escHtml(d.dueDate)}</td></tr>` : ''}
        </table>
        <table class="a4-data-table">
          <thead><tr><th>연번</th><th>품목명</th><th>규격</th><th>단위</th><th>수량</th><th>단가</th><th>금액</th><th>비고</th></tr></thead>
          <tbody>${rowsHtml || '<tr><td colspan="8" class="center" style="color:#94a3b8;">품목을 추가해 주세요</td></tr>'}${vatRow}<tr class="total-row"><td colspan="6" class="center">합 계 (${d.vatIncluded ? 'VAT 포함' : 'VAT 별도'})</td><td class="num">${t.total.toLocaleString('ko-KR')}</td><td>${escHtml(t.korean)}</td></tr></tbody>
        </table>
        ${d.note ? `<p style="margin-top:10px;font-size:12.5px;">※ 비고: ${escHtml(d.note)}</p>` : ''}
      `;
    } else {
      const d = forms.plan;
      const isReport = d.subMode === 'report';
      const rowsHtml = (d.schedule || []).map((s) => `<tr><td class="center">${escHtml(s.time || '')}</td><td>${escHtml(s.content || '')}</td><td class="center">${escHtml(s.owner || '')}</td></tr>`).join('');
      $('paperRichWrap').innerHTML = `
        <table class="a4-meta-table">
          <tr><th>목 적</th><td>${escHtml(d.purpose || '-')}</td></tr>
          <tr><th>일시/기간</th><td>${escHtml(d.period || '-')}</td></tr>
          <tr><th>장 소</th><td>${escHtml(d.place || '-')}</td></tr>
          <tr><th>대 상</th><td>${escHtml(d.target || '-')}</td></tr>
        </table>
        <div style="font-weight:800;margin:8px 0 4px;">■ 세부 추진 내용</div>
        <table class="a4-data-table">
          <thead><tr><th style="width:24%;">일시 / 차시</th><th>세부 내용</th><th style="width:18%;">담당</th></tr></thead>
          <tbody>${rowsHtml || '<tr><td colspan="3" class="center" style="color:#94a3b8;">일정을 추가해 주세요</td></tr>'}</tbody>
        </table>
        ${d.budgetSummary ? `<p style="margin-top:8px;"><strong>■ ${isReport ? '예산 집행 내역' : '소요 예산'}:</strong> ${escHtml(d.budgetSummary)}</p>` : ''}
        ${d.effectOrResult ? `<p style="margin-top:6px;"><strong>■ ${isReport ? '추진 결과 및 성과' : '기대 효과'}:</strong> ${escHtml(d.effectOrResult)}</p>` : ''}
        ${d.nextSteps ? `<p style="margin-top:6px;"><strong>■ ${isReport ? '개선점 및 향후 계획' : '향후 추진 일정'}:</strong> ${escHtml(d.nextSteps)}</p>` : ''}
      `;
    }
    renderPaperFooter();
  }

  // ==================== 핵심 3: 공문 수정 AI 채팅 (Gemini AI + 오프라인 스마트 명령) ====================
  function appendChatBubble(role, text) {
    const log = $('chatLog');
    const div = document.createElement('div');
    div.className = `dm-bubble ${role}`;
    div.textContent = text;
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
  }

  function applyOfflineChatCommand(cmd) {
    const school = (persisted.profile && persisted.profile.schoolName) || '○○고등학교';
    if (activeType !== 'internal' && activeType !== 'external') {
      return '현재 지출품의/계획서 모드입니다. 일반 공문 또는 대외공문 모드에서 채팅 수정을 쓰시거나, ✨ AI 설정에 Gemini API 키를 연결해 주세요!';
    }
    let body = forms[activeType].renderedBody || convertMemoToOfficialFormat(forms[activeType].memo, activeType === 'external');

    // 1) 관련 공문 추가
    if (/관련\s*공문|관련\s*추가/.test(cmd)) {
      if (!/^1\.\s*관련:/m.test(body)) {
        const shifted = body.replace(/^(\d+)\.\s/gm, (_, n) => `${Number(n) + 1}. `);
        body = normalizeOfficialRules(`1. 관련: ${school}-0000(${formatTodayShort()})호.\n${shifted}`);
        forms[activeType].renderedBody = body;
        renderPaper();
        return `1번 항목에 "1. 관련: ${school}-0000(${formatTodayShort()})호."를 추가하고 기존 번호를 자동 조정했습니다!`;
      }
      return '이미 1번에 관련 공문 항목이 들어 있습니다. 오른쪽 본문을 클릭해 문서번호만 바로 고치실 수 있어요.';
    }

    // 2) 붙임 서류 추가
    if (/붙임/.test(cmd)) {
      const m = cmd.match(/붙임(?:에)?\s+(.+?)(?:을|를)?\s*추가/);
      const rawName = m && m[1] ? m[1].trim() : '';
      const newAttach = (rawName && !/^(서류|파일|목록|항목)$/.test(rawName)) ? rawName : '세부 추진 계획서 1부.';
      const formattedAttach = /부\.?$/.test(newAttach) ? newAttach : `${newAttach} 1부.`;
      if (/^붙임\s+/m.test(body)) {
        body = normalizeOfficialRules(`${body.replace(/\s*끝\.?$/, '')}\n${formattedAttach}`);
      } else {
        body = normalizeOfficialRules(`${body.replace(/\s*끝\.?$/, '')}\n\n붙임  ${formattedAttach}`);
      }
      forms[activeType].renderedBody = body;
      renderPaper();
      return `붙임 서류에 "${formattedAttach}"을(를) 추가하고 끝. 표기를 자동 정돈했습니다!`;
    }

    // 3) 1) 하위항목 추가
    if (/하위항목|1\)/.test(cmd)) {
      const lines = body.split('\n');
      let lastHangulIdx = -1;
      for (let i = 0; i < lines.length; i++) {
        if (/^\s*[가-하]\.\s/.test(lines[i])) lastHangulIdx = i;
      }
      if (lastHangulIdx !== -1) {
        lines.splice(lastHangulIdx + 1, 0, '    1) 세부 추진 사항 1', '    2) 세부 추진 사항 2');
        forms[activeType].renderedBody = normalizeOfficialRules(lines.join('\n'));
        renderPaper();
        return '마지막 가.~하. 항목 아래에 1), 2) 하위항목(4타 들여쓰기)을 추가했습니다!';
      }
      forms[activeType].renderedBody = normalizeOfficialRules(`${body.replace(/\s*끝\.?$/, '')}\n  가. 세부 사항\n    1) 세부 내용 1\n    2) 세부 내용 2`);
      renderPaper();
      return '가. 항목과 1), 2) 하위항목을 추가했습니다!';
    }

    // 4) 더 격식있게 / 정중하게
    if (/격식|정중|공문체|다듬/.test(cmd)) {
      const polished = body
        .split('\n')
        .map((l) => polishSentenceCasualToOfficial(l))
        .join('\n');
      forms[activeType].renderedBody = normalizeOfficialRules(polished);
      renderPaper();
      return '공문 어투를 정중하게 다듬고 띄어쓰기·들여쓰기 규정을 정돈했습니다!';
    }

    // 5) "일시를 16:00으로 바꿔줘" / "장소를 강당으로 바꿔줘" / "대상을 전교생으로 바꿔줘"
    const repMatch = cmd.match(/(일시|시간|장소|대상|준비사항|준비물)(?:을|를)?\s+(.+?)(?:으로|로)\s*(?:바꿔|변경|수정)/);
    if (repMatch) {
      const field = repMatch[1];
      const nextVal = repMatch[2].trim();
      const re = new RegExp(`(^\\s*[가-하]\\.\\s*${field}\\s*[:：]\\s*)(.*)$`, 'm');
      if (re.test(body)) {
        forms[activeType].renderedBody = body.replace(re, `$1${nextVal}`);
        renderPaper();
        return `'${field}' 항목을 "${nextVal}"(으)로 바로 수정했습니다!`;
      }
    }

    return '오프라인 모드에서는 위 4개 빠른 버튼이나 "일시를 ~로 바꿔줘 / 붙임에 ~ 추가해줘" 명령을 바로 처리합니다. 자유로운 AI 문장 수정은 우측 상단 [✨ AI 설정]에 무료 Gemini 키를 넣으시면 바로 활성화됩니다!';
  }

  function applyStructuredAiResult(type, data) {
    if (!data || typeof data !== 'object') return;
    if (type === 'pumui') {
      const cur = forms.pumui;
      if (data.title !== undefined) cur.title = String(data.title || '');
      if (data.budgetCode !== undefined) cur.budgetCode = String(data.budgetCode || '');
      if (data.reason !== undefined) cur.reason = String(data.reason || '');
      if (data.dueDate !== undefined) cur.dueDate = String(data.dueDate || '');
      if (data.vatIncluded !== undefined) cur.vatIncluded = Boolean(data.vatIncluded);
      if (data.note !== undefined) cur.note = String(data.note || '');
      if (Array.isArray(data.items) && data.items.length > 0) {
        cur.items = data.items.map((it) => ({
          name: String((it && it.name) || ''),
          spec: String((it && it.spec) || ''),
          unit: String((it && it.unit) || '개'),
          qty: Math.max(0, Number(it && it.qty) || 1),
          unitPrice: Math.max(0, Number(it && it.unitPrice) || 0),
          note: String((it && it.note) || ''),
        }));
      }
      return;
    }
    if (type === 'plan') {
      const cur = forms.plan;
      if (data.subMode === 'report' || data.subMode === 'plan') cur.subMode = data.subMode;
      if (data.title !== undefined) cur.title = String(data.title || '');
      if (data.purpose !== undefined) cur.purpose = String(data.purpose || '');
      if (data.period !== undefined) cur.period = String(data.period || '');
      if (data.place !== undefined) cur.place = String(data.place || '');
      if (data.target !== undefined) cur.target = String(data.target || '');
      if (data.budgetSummary !== undefined) cur.budgetSummary = String(data.budgetSummary || '');
      if (data.effectOrResult !== undefined) cur.effectOrResult = String(data.effectOrResult || '');
      if (data.nextSteps !== undefined) cur.nextSteps = String(data.nextSteps || '');
      if (Array.isArray(data.schedule) && data.schedule.length > 0) {
        cur.schedule = data.schedule.map((s) => ({
          time: String((s && s.time) || ''),
          content: String((s && s.content) || ''),
          owner: String((s && s.owner) || ''),
        }));
      }
    }
  }

  async function handleChatSend(rawCmd) {
    const cmd = String(rawCmd || $('chatInput').value || '').trim();
    if (!cmd) return;
    $('chatInput').value = '';
    appendChatBubble('user', cmd);

    const hasKey = Boolean((persisted.geminiApiKey || '').trim());
    if (!hasKey) {
      const reply = applyOfflineChatCommand(cmd);
      appendChatBubble('bot', reply);
      return;
    }

    const sendBtn = $('btnChatSend');
    sendBtn.disabled = true;
    sendBtn.textContent = '수정 중…';
    try {
      const currentData = (activeType === 'pumui' || activeType === 'plan')
        ? forms[activeType]
        : { title: getCurrentPaperTitle(), body: buildPlainText() };
      const res = await api.generateAi({
        docType: activeType,
        prompt: cmd,
        profile: persisted.profile,
        currentData,
        mode: 'chat',
      });
      if (res && res.ok && res.data) {
        if (activeType === 'pumui' || activeType === 'plan') {
          applyStructuredAiResult(activeType, res.data);
        } else {
          if (res.data.title) forms[activeType].title = res.data.title;
          if (res.data.body) {
            forms[activeType].renderedBody = normalizeOfficialRules(res.data.body);
          }
        }
        renderForm();
        renderPaper();
        appendChatBubble('bot', res.data.reply || '요청하신 내용을 반영해 수정했습니다!');
      } else {
        appendChatBubble('bot', (res && res.error) || 'AI 수정에 실패해 오프라인 규칙으로 시도합니다.');
      }
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = '보내기';
    }
  }

  // ==================== 보관함 / 최근 이력 ====================
  async function recordRecentDoc() {
    const entry = {
      id: `rec-${Date.now()}`,
      docType: activeType,
      title: getCurrentPaperTitle() || '제목 없음',
      savedAt: new Date().toLocaleString('ko-KR'),
      data: JSON.parse(JSON.stringify(forms[activeType])),
    };
    const nextRecent = [entry, ...(persisted.recentDocs || []).filter((r) => r.title !== entry.title || r.docType !== entry.docType)].slice(0, 15);
    const res = await api.saveState({ recentDocs: nextRecent });
    if (res && res.state) persisted = res.state;
  }

  function renderLibraryLists() {
    const typeName = (id) => (docTypes.find((d) => d.id === id) || {}).shortName || id;
    const savedEl = $('savedTemplatesList');
    const saved = persisted.savedTemplates || [];
    savedEl.innerHTML = saved.length === 0 ? '<div class="dm-list-meta" style="padding:8px 0;">저장한 내 템플릿이 없습니다. [⭐ 템플릿 저장]으로 자주 쓰는 공문을 보관해 보세요!</div>' : '';
    saved.forEach((tpl, idx) => {
      const row = document.createElement('div');
      row.className = 'dm-list-item';
      row.innerHTML = `<div><div class="dm-list-title">[${escHtml(typeName(tpl.docType))}] ${escHtml(tpl.name)}</div><div class="dm-list-meta">${escHtml(tpl.savedAt || '')}</div></div><div class="dm-list-actions"><button class="dm-btn dm-btn-primary" data-act="load">불러오기</button><button class="dm-btn dm-btn-outline" data-act="del">삭제</button></div>`;
      row.querySelector('[data-act="load"]').addEventListener('click', () => {
        activeType = tpl.docType || 'internal';
        renderModeSection();
        applyPreset(activeType, tpl.data || {});
        $('libraryModal').classList.add('hidden');
        showToast(`'${tpl.name}' 템플릿을 불러왔습니다.`, 'success');
      });
      row.querySelector('[data-act="del"]').addEventListener('click', async () => {
        const res = await api.saveState({ savedTemplates: saved.filter((_, i) => i !== idx) });
        if (res && res.state) persisted = res.state;
        renderHeaderStatus();
        renderLibraryLists();
      });
      savedEl.appendChild(row);
    });

    const recEl = $('recentDocsList');
    const rec = persisted.recentDocs || [];
    recEl.innerHTML = rec.length === 0 ? '<div class="dm-list-meta" style="padding:8px 0;">복사하거나 저장한 문서가 자동으로 기록됩니다.</div>' : '';
    rec.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'dm-list-item';
      row.innerHTML = `<div><div class="dm-list-title">[${escHtml(typeName(item.docType))}] ${escHtml(item.title)}</div><div class="dm-list-meta">${escHtml(item.savedAt || '')}</div></div><div class="dm-list-actions"><button class="dm-btn dm-btn-outline" data-act="load">열기</button></div>`;
      row.querySelector('[data-act="load"]').addEventListener('click', () => {
        activeType = item.docType || 'internal';
        renderModeSection();
        applyPreset(activeType, item.data || {});
        $('libraryModal').classList.add('hidden');
        showToast('최근 문서를 불러왔습니다.', 'success');
      });
      recEl.appendChild(row);
    });
  }

  // ==================== 이벤트 연결 ====================
  function bindEvents() {
    // 중앙 스튜디오 패널 전환 (✍ 작성·메모 ↔ 💬 대화 수정)
    $('btnPanelCompose').addEventListener('click', () => switchDrawerPanel('compose'));
    $('btnPanelChat').addEventListener('click', () => switchDrawerPanel('chat'));
    if ($('btnJumpToChat')) {
      $('btnJumpToChat').addEventListener('click', () => switchDrawerPanel('chat'));
    }

    // 오른쪽 A4 용지 직접 타이핑 동기화
    $('paperTitle').addEventListener('input', () => {
      forms[activeType].title = $('paperTitle').textContent || '';
      const fld = $('fldTitle') || $('fldPumuiTitle') || $('fldPlanTitle');
      if (fld) fld.value = forms[activeType].title;
    });
    $('paperBodyWrap').addEventListener('input', () => {
      if (activeType === 'internal' || activeType === 'external') {
        forms[activeType].renderedBody = $('paperBodyWrap').innerText;
      }
    });

    // [⇄ 공문 서식 / 품의서 / 계획서 초안 생성하기]
    $('btnGenerateDraft').addEventListener('click', async () => {
      const btn = $('btnGenerateDraft');
      const hasApiKey = Boolean((persisted.geminiApiKey || '').trim());

      if (activeType === 'pumui' || activeType === 'plan') {
        const d = forms[activeType];
        const aiMemo = String(d.aiMemo || '').trim();
        const promptParts = [];
        if (aiMemo) promptParts.push(`요청 메모: ${aiMemo}`);
        if (d.title) promptParts.push(`제목: ${d.title}`);
        if (activeType === 'pumui') {
          if (d.budgetCode) promptParts.push(`예산과목: ${d.budgetCode}`);
          if (d.reason) promptParts.push(`지출사유: ${d.reason}`);
          if (d.dueDate) promptParts.push(`집행기한: ${d.dueDate}`);
          const validIts = (d.items || []).filter((it) => it && String(it.name || '').trim());
          if (validIts.length > 0) promptParts.push(`기존 품목 참고: ${JSON.stringify(validIts)}`);
        } else {
          promptParts.push(`문서 성격: ${d.subMode === 'report' ? '결과보고서(report)' : '운영 계획서(plan)'}`);
          if (d.purpose) promptParts.push(`목적: ${d.purpose}`);
          if (d.period) promptParts.push(`일시/기간: ${d.period}`);
          if (d.place) promptParts.push(`장소: ${d.place}`);
          if (d.target) promptParts.push(`대상: ${d.target}`);
          if (d.budgetSummary) promptParts.push(`예산: ${d.budgetSummary}`);
        }

        if (!hasApiKey) {
          renderPaper();
          showToast(
            aiMemo
              ? 'AI 자동 작성을 사용하려면 좌측 하단 [✨ AI]에서 무료 Gemini API 키를 연결해 주세요!'
              : '오른쪽 A4 미리보기에 반영했습니다! (좌측 하단 [✨ AI] 키 연결 시 AI 자동 작성 가능)',
            aiMemo ? 'warn' : 'success',
          );
          return;
        }

        if (promptParts.length === 0 || (activeType === 'plan' && promptParts.length === 1 && !aiMemo && !d.title && !d.purpose)) {
          showToast('AI 요청 메모나 제목을 먼저 입력해 주세요.', 'warn');
          return;
        }

        btn.disabled = true;
        btn.textContent = activeType === 'pumui'
          ? '✨ AI가 지출품의서와 품목 산출표를 작성 중…'
          : '✨ AI가 계획서와 세부 추진 일정표를 작성 중…';
        try {
          const res = await api.generateAi({
            docType: activeType,
            prompt: promptParts.join('\n'),
            profile: persisted.profile,
            currentData: d,
            mode: 'draft',
          });
          if (res && res.ok && res.data) {
            applyStructuredAiResult(activeType, res.data);
            renderForm();
            renderPaper();
            showToast(
              activeType === 'pumui'
                ? `AI(${res.model})가 지출품의서와 품목표를 작성했습니다!`
                : `AI(${res.model})가 계획서와 세부 일정표를 작성했습니다!`,
              'success',
            );
          } else {
            showToast((res && res.error) || 'AI 초안 생성에 실패했습니다.', 'warn');
          }
        } finally {
          btn.disabled = false;
          btn.textContent = (MODE_META[activeType] || MODE_META.internal).cta;
        }
        return;
      }

      const memo = (forms[activeType].memo || '').trim();
      const title = (forms[activeType].title || '').trim();
      if (!memo && !title) {
        showToast('제목이나 대략적인 메모를 먼저 입력하거나 [🪄 예시 채우기]를 눌러 보세요.', 'warn');
        return;
      }

      // Gemini API 키가 있으면 AI로 고품질 생성, 없으면 즉시 오프라인 행정규정 자동 변환!
      if (hasApiKey) {
        btn.disabled = true;
        btn.textContent = '✨ AI가 공문 서식(1. 가. 1))으로 초안을 작성 중…';
        try {
          const res = await api.generateAi({
            docType: activeType,
            prompt: `제목: ${title}\n내용 메모:\n${memo}`,
            profile: persisted.profile,
            currentData: forms[activeType],
            mode: 'draft',
          });
          if (res && res.ok && res.data) {
            if (res.data.title) forms[activeType].title = res.data.title;
            const combined = `${res.data.body || ''}${res.data.attachments ? `\n\n붙임  ${res.data.attachments}` : ''}`;
            forms[activeType].renderedBody = normalizeOfficialRules(combined);
            renderForm();
            renderPaper();
            showToast(`AI(${res.model})가 공문 초안을 생성했습니다!`, 'success');
            return;
          }
        } finally {
          btn.disabled = false;
          btn.textContent = (MODE_META[activeType] || MODE_META.internal).cta;
        }
      }

      forms[activeType].renderedBody = convertMemoToOfficialFormat(memo, activeType === 'external');
      renderPaper();
      showToast('행정 규정(1. 가. 1) / 붙임 / 끝.)에 맞춰 초안을 생성했습니다!', 'success');
    });

    // [🗑 전체 삭제] & [🪄 예시 채우기]
    $('btnClearForm').addEventListener('click', () => {
      if (activeType === 'internal' || activeType === 'external') {
        forms[activeType] = { title: '', memo: '', receiver: activeType === 'internal' ? '내부결재' : '', via: '', renderedBody: '' };
      } else if (activeType === 'pumui') {
        forms.pumui = { aiMemo: '', title: '', budgetCode: '', reason: '', dueDate: '', vatIncluded: true, items: [{ name: '', spec: '', unit: '개', qty: 1, unitPrice: 0, note: '' }], note: '' };
      } else {
        forms.plan = { aiMemo: '', subMode: 'plan', title: '', purpose: '', period: '', place: '', target: '', schedule: [{ time: '', content: '', owner: '' }], budgetSummary: '', effectOrResult: '', nextSteps: '' };
      }
      renderForm();
      renderPaper();
      showToast('입력 내용을 초기화했습니다.');
    });

    $('btnFillExample').addEventListener('click', () => {
      const list = presets[activeType] || [];
      if (list.length > 0) {
        const pick = list[Math.floor(Math.random() * list.length)];
        applyPreset(activeType, pick);
        showToast(`'${pick.name}' 예시를 채웠습니다!`, 'success');
      }
    });

    // [📐 규정 정돈]
    $('btnFixRules').addEventListener('click', () => {
      if (activeType === 'internal' || activeType === 'external') {
        const cur = $('paperBodyWrap').innerText || forms[activeType].renderedBody;
        forms[activeType].renderedBody = normalizeOfficialRules(cur);
        renderPaper();
        showToast('1. 가. 1) 들여쓰기 · 관련 호. · 붙임 · 끝. 규정을 정돈했습니다!', 'success');
      } else {
        renderPaper();
        showToast('표 합계와 서식을 최신 상태로 정돈했습니다!', 'success');
      }
    });

    // 복사 · .docx · K-에듀파인 연동
    const copyPlain = async () => {
      const text = buildPlainText();
      await api.copyRich({ text });
      recordRecentDoc();
      showToast('K-에듀파인 본문을 복사했습니다! (Ctrl+V)', 'success');
    };
    $('btnCopyPlain').addEventListener('click', copyPlain);
    $('btnTopCopyBody').addEventListener('click', copyPlain);

    $('btnCopyHwp').addEventListener('click', async () => {
      await api.copyRich({ text: buildPlainText(), html: buildHwpHtml() });
      recordRecentDoc();
      showToast('한글(HWP) 서식(표·테두리 포함)을 복사했습니다!', 'success');
    });

    $('btnExportDocx').addEventListener('click', async () => {
      const res = await api.exportDocx(buildDocxPayload());
      if (res && res.ok) {
        recordRecentDoc();
        showToast('Word / 한글 호환(.docx) 파일로 저장했습니다!', 'success');
      }
    });

    const sendEdu = async (target) => {
      await recordRecentDoc();
      const formSel = $('edufineFormSelect');
      const selectedForm = target === 'draft'
        ? (formSel ? formSel.value : (persisted.edufineFormName || ''))
        : '';
      // K-에듀파인 기안창에는 학교명·수신·제목·기안자가 이미 서식에 있으므로 순수 본문 텍스트만 클립보드에 담아야 줄바꿈과 양식이 깨지지 않음
      // (단, 계획서/품의서를 기안창에 붙일 때는 세부 추진 내용 표가 유지되도록 HTML 및 구조화 bodyBlocks 함께 전달)
      const useRichHtml = target === 'draft' && (activeType === 'pumui' || activeType === 'plan');
      const richHtml = activeType === 'plan' && target === 'draft' ? buildPlanDraftHwpHtml() : buildHwpHtml();
      const bodyBlocks = buildEdufineBodyBlocks(target);
      await api.openInEdufine({
        target,
        title: getCurrentPaperTitle(),
        bodyText: buildPlainText({ forEdufinePumui: target === 'pumui', includeDueDate: target !== 'pumui' }),
        htmlText: useRichHtml ? richHtml : '',
        bodyBlocks,
        formName: selectedForm,
        items: activeType === 'pumui' ? (forms.pumui.items || []) : [],
        dueDate: activeType === 'pumui' ? (forms.pumui.dueDate || '') : '',
        budgetCode: activeType === 'pumui' ? (forms.pumui.budgetCode || '') : '',
      });
      showToast(
        target === 'pumui'
          ? 'K-에듀파인 [품의] 화면으로 연동합니다! (본문 복사 완료)'
          : (selectedForm
            ? `K-에듀파인 [${selectedForm}]을 자동으로 열고 작성합니다!`
            : 'K-에듀파인 [기안] 화면으로 연동합니다! (순수 본문 복사 완료)'),
        'success',
      );
    };
    $('btnSendEduDraft').addEventListener('click', () => sendEdu('draft'));
    $('btnSendEduPumui').addEventListener('click', () => sendEdu('pumui'));

    if ($('edufineFormSelect')) {
      $('edufineFormSelect').addEventListener('change', async () => {
        const val = $('edufineFormSelect').value;
        persisted.edufineFormName = val;
        await api.saveState({ edufineFormName: val });
        showToast(val ? `기본 기안 서식을 '${val}'(으)로 저장했습니다.` : '기안 연동 시 공용서식 목록만 열도록 설정했습니다.');
      });
    }

    // 채팅 이벤트
    $('btnChatSend').addEventListener('click', () => handleChatSend());
    $('chatInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleChatSend();
      }
    });
    document.querySelectorAll('#chatQuickChips .dm-qchip').forEach((btn) => {
      btn.addEventListener('click', () => handleChatSend(btn.dataset.cmd));
    });

    // 템플릿 저장 & 모달
    $('btnSaveAsTemplate').addEventListener('click', async () => {
      const name = getCurrentPaperTitle();
      if (!name) {
        showToast('문서 제목을 먼저 입력해 주세요.', 'warn');
        return;
      }
      const tpl = {
        id: `tpl-${Date.now()}`,
        name,
        docType: activeType,
        savedAt: new Date().toLocaleDateString('ko-KR'),
        data: JSON.parse(JSON.stringify(forms[activeType])),
      };
      const res = await api.saveState({ savedTemplates: [tpl, ...(persisted.savedTemplates || [])].slice(0, 40) });
      if (res && res.state) persisted = res.state;
      renderHeaderStatus();
      showToast(`'${name}'을(를) 내 템플릿으로 저장했습니다!`, 'success');
    });

    document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => $(b.dataset.close).classList.add('hidden')));
    $('btnOpenRules').addEventListener('click', () => $('rulesModal').classList.remove('hidden'));
    $('profileBadge').addEventListener('click', () => {
      const p = persisted.profile || {};
      $('profSchoolName').value = p.schoolName || '';
      $('profDepartment').value = p.department || '';
      $('profRole').value = p.authorRole || '';
      $('profName').value = p.authorName || '';
      $('profPhone').value = p.phone || '';
      $('profEmail').value = p.email || '';
      $('profAddress').value = p.address || '';
      $('profileModal').classList.remove('hidden');
    });
    $('btnSaveProfile').addEventListener('click', async () => {
      const profile = {
        schoolName: $('profSchoolName').value.trim() || '○○고등학교',
        department: $('profDepartment').value.trim(),
        authorRole: $('profRole').value.trim(),
        authorName: $('profName').value.trim(),
        phone: $('profPhone').value.trim(),
        email: $('profEmail').value.trim(),
        address: $('profAddress').value.trim(),
      };
      const res = await api.saveState({ profile });
      if (res && res.state) persisted = res.state;
      renderHeaderStatus();
      renderPaperFooter();
      $('profileModal').classList.add('hidden');
      showToast('우리 학교·기안자 프로필을 저장했습니다!', 'success');
    });
    $('btnOpenLibrary').addEventListener('click', () => { renderLibraryLists(); $('libraryModal').classList.remove('hidden'); });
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

    const openAiSettingsModal = () => {
      $('aiApiKeyInput').value = persisted.geminiApiKey || '';
      populateModelSelect([], persisted.geminiModel || 'auto');
      $('aiModal').classList.remove('hidden');
      if ((persisted.geminiApiKey || '').trim()) {
        refreshLiveModels(persisted.geminiApiKey, false);
      }
    };

    $('btnOpenAiSettings').addEventListener('click', openAiSettingsModal);
    if ($('btnChatOpenAi')) {
      $('btnChatOpenAi').addEventListener('click', openAiSettingsModal);
    }
    if ($('btnFetchModels')) {
      $('btnFetchModels').addEventListener('click', async () => {
        const res = await refreshLiveModels(null, true);
        if (res && res.ok) {
          showToast(`최신 Gemini 모델 ${res.models.length}개를 불러왔습니다! (최신: ${res.recommended})`, 'success');
        } else {
          showToast((res && res.error) || 'API 키를 확인해 주세요.', 'error');
        }
      });
    }
    $('btnSaveAiSettings').addEventListener('click', async () => {
      const key = $('aiApiKeyInput').value.trim();
      let selectedModel = $('aiModelSelect').value || 'auto';
      if (key) {
        // API 키 저장 시 자동으로 최신 모델 목록을 동기화해 항상 최신 상태 유지
        const live = await refreshLiveModels(key, true);
        if (live && live.ok && live.recommended && selectedModel !== 'auto' && !live.models.some((m) => m.id === selectedModel)) {
          selectedModel = 'auto';
        }
      }
      const res = await api.saveState({
        geminiApiKey: key,
        geminiModel: selectedModel,
      });
      if (res && res.state) persisted = res.state;
      renderHeaderStatus();
      $('aiModal').classList.add('hidden');
      showToast(key ? 'Gemini API 키와 최신 모델 설정을 저장했습니다!' : '오프라인 모드로 설정했습니다.', 'success');
    });
  }

  async function init() {
    const initData = await api.getInitData();
    persisted = initData.state || persisted;
    docTypes = initData.docTypes || [];
    presets = initData.presets || {};
    edufineForms = initData.edufineForms || [];

    const formSel = $('edufineFormSelect');
    if (formSel && edufineForms.length > 0) {
      formSel.innerHTML = edufineForms
        .map((f) => `<option value="${escHtml(f.id)}">${escHtml(f.label)}</option>`)
        .join('');
      const savedForm = persisted.edufineFormName !== undefined ? persisted.edufineFormName : '표준서식(결재4인,협조4인)';
      formSel.value = edufineForms.some((f) => f.id === savedForm) ? savedForm : '표준서식(결재4인,협조4인)';
    }

    // 참고 사이트와 같은 직관적 첫 화면 예시로 초기화 (심폐소생술 연수 스타일 + 각 탭 첫 프리셋)
    const school = (persisted.profile && persisted.profile.schoolName) || '○○고등학교';
    forms.internal = {
      title: '2026학년도 교직원 심폐소생술 연수 실시 안내',
      receiver: '내부결재',
      via: '',
      memo: [
        `관련: ${school}-9292(2026. 4. 1.)`,
        '교직원의 응급처치 및 안전 역량 강화를 위해 2026학년도 교직원 심폐소생술 등 응급처치 교육을 실시하오니 전 교직원은 참석 바람.',
        '일시: 2026. 4. 15.(수) 15:30 ~ 17:30',
        '장소: 본교 시청각실',
        '세부 일정',
        '- 기본 이론 및 심폐소생술 원리 교육(40분)',
        '- 자동심장충격기(AED) 사용법 및 실습(80분)',
        '대상: 본교 전 교직원',
        '준비사항: 실습에 편안한 복장',
        '붙임: 2026학년도 교직원 심폐소생술 교육 세부 계획 1부, 참석 대상자 명단 서식 1부',
      ].join('\n'),
      renderedBody: '',
    };
    forms.internal.renderedBody = convertMemoToOfficialFormat(forms.internal.memo, false);

    ['pumui', 'plan', 'external'].forEach((t) => {
      if (presets[t] && presets[t][0]) applyPreset(t, presets[t][0]);
    });

    bindEvents();
    renderHeaderStatus();
    renderModeSection();
    renderForm();
    renderPaper();
  }

  init();
})();
