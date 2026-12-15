/**
 * 가정통신문 메이커 백엔드 서비스
 * 1) 무의존성 표준 OOXML(.docx) 가정통신문 생성기 (MS Word + 한컴오피스 한글 완벽 호환, 절취선·회신서 표 포함)
 * 2) Gemini API 가정통신문 초안 생성 · 대화 수정 · 다문화 가정용 핵심 요약
 * 3) K-에듀파인 '가정통신문 발송 내부기안' 자동 조립기
 */
const fs = require('fs');
const {
  createZipBuffer,
  escXml,
  extractJsonObject,
  listGeminiModels,
} = require('./docMakerService');
const { getImageDimensions } = require('./noticeTemplateService');

function makeInlineImagePara(rId, cxEmu, cyEmu, docPrId = 1, align = 'center') {
  return `<w:p><w:pPr><w:jc w:val="${align}"/><w:spacing w:before="0" w:after="60"/></w:pPr>`
    + '<w:r><w:drawing>'
    + '<wp:inline distT="0" distB="0" distL="0" distR="0" '
    + 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
    + `<wp:extent cx="${cxEmu}" cy="${cyEmu}"/>`
    + `<wp:docPr id="${docPrId}" name="SchoolImage${docPrId}"/>`
    + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
    + '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="image${docPrId}"/><pic:cNvPicPr/></pic:nvPicPr>`
    + `<pic:blipFill><a:blip r:embed="${rId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
    + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cxEmu}" cy="${cyEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`
    + '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
}

// ==================== OOXML 헬퍼 (가정통신문 전용 스타일) ====================
function makeNoticePara(text, opts = {}) {
  const {
    bold = false,
    size = 21, // 10.5pt
    align = 'left',
    spaceBefore = 35,
    spaceAfter = 55,
    indentLeft = 0,
    color = '1C1917',
    shadingFill = '',
    topBorder = null,
    bottomBorder = null,
    lineSpacing = 320,
  } = opts;

  const pPrParts = [
    `<w:jc w:val="${align}"/>`,
    `<w:spacing w:before="${spaceBefore}" w:after="${spaceAfter}" w:line="${lineSpacing}" w:lineRule="auto"/>`,
  ];
  if (indentLeft > 0) pPrParts.push(`<w:ind w:left="${indentLeft}"/>`);
  if (shadingFill) pPrParts.push(`<w:shd w:val="clear" w:color="auto" w:fill="${shadingFill}"/>`);

  if (topBorder || bottomBorder) {
    const bParts = [];
    if (topBorder) {
      bParts.push(`<w:top w:val="${topBorder.val || 'single'}" w:sz="${topBorder.sz || 6}" w:space="${topBorder.space || 6}" w:color="${topBorder.color || '1F2937'}"/>`);
    }
    if (bottomBorder) {
      bParts.push(`<w:bottom w:val="${bottomBorder.val || 'single'}" w:sz="${bottomBorder.sz || 12}" w:space="${bottomBorder.space || 6}" w:color="${bottomBorder.color || '1F2937'}"/>`);
    }
    pPrParts.push(`<w:pBdr>${bParts.join('')}</w:pBdr>`);
  }

  const rPrParts = [
    '<w:rFonts w:ascii="맑은 고딕" w:hAnsi="맑은 고딕" w:eastAsia="맑은 고딕" w:cs="맑은 고딕"/>',
    `<w:sz w:val="${size}"/>`,
    `<w:szCs w:val="${size}"/>`,
    `<w:color w:val="${color}"/>`,
  ];
  if (bold) rPrParts.push('<w:b/>');

  return `<w:p><w:pPr>${pPrParts.join('')}</w:pPr><w:r><w:rPr>${rPrParts.join('')}</w:rPr><w:t xml:space="preserve">${escXml(text)}</w:t></w:r></w:p>`;
}

function makeNoticeTable(headers, rows, colWidths, alignments = [], accentFill = 'F1F5F9', borderColor = '64748B') {
  const borderXml = '<w:tblBorders>'
    + `<w:top w:val="single" w:sz="6" w:space="0" w:color="${borderColor}"/>`
    + `<w:bottom w:val="single" w:sz="6" w:space="0" w:color="${borderColor}"/>`
    + `<w:left w:val="single" w:sz="6" w:space="0" w:color="${borderColor}"/>`
    + `<w:right w:val="single" w:sz="6" w:space="0" w:color="${borderColor}"/>`
    + '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>'
    + '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>'
    + '</w:tblBorders>';

  const totalW = colWidths.reduce((a, b) => a + b, 0) || 9360;
  const gridXml = `<w:tblGrid>${colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>`;

  const makeRow = (cells, isHeader = false, isTotal = false, isFirstColHeader = false) => {
    const tcXml = cells.map((val, idx) => {
      const cellHeader = isHeader || (isFirstColHeader && idx === 0);
      const bg = cellHeader ? accentFill : (isTotal ? 'F8FAFC' : '');
      const align = isHeader ? 'center' : (alignments[idx] || 'left');
      const shd = bg ? `<w:shd w:val="clear" w:color="auto" w:fill="${bg}"/>` : '';
      const lines = String(val ?? '').split(/\r?\n/);
      const paras = lines.map((ln) => makeNoticePara(ln, {
        bold: cellHeader || isTotal,
        size: isHeader ? 19 : 18,
        align,
        spaceBefore: 24,
        spaceAfter: 24,
        lineSpacing: 280,
      })).join('');
      return `<w:tc><w:tcPr><w:tcW w:w="${colWidths[idx] || 1500}" w:type="dxa"/>${shd}<w:vAlign w:val="center"/></w:tcPr>${paras}</w:tc>`;
    }).join('');
    return `<w:tr>${tcXml}</w:tr>`;
  };

  const trs = [];
  if (headers && headers.length > 0) trs.push(makeRow(headers, true, false, false));
  for (const r of rows) {
    if (r && r.__total) trs.push(makeRow(r.cells, false, true, false));
    else if (r && r.__kv) trs.push(makeRow(r.cells, false, false, true));
    else trs.push(makeRow(Array.isArray(r) ? r : [], false, false, false));
  }

  return `<w:tbl><w:tblPr><w:tblW w:w="${totalW}" w:type="dxa"/>${borderXml}`
    + '<w:tblCellMar><w:top w:w="55" w:type="dxa"/><w:bottom w:w="55" w:type="dxa"/><w:left w:w="85" w:type="dxa"/><w:right w:w="85" w:type="dxa"/></w:tblCellMar>'
    + `</w:tblPr>${gridXml}${trs.join('')}</w:tbl>`;
}

/**
 * 가정통신문 데이터를 Word & 한컴오피스 한글 호환 .docx Buffer로 빌드
 */
function buildNoticeDocxBuffer(payload = {}) {
  const {
    paperStyle = 'classic',
    schoolName = '○○고등학교',
    senderTitle = '○○고등학교장',
    showStampHint = true,
    noticeNo = '',
    issueDate = '',
    target = '',
    department = '',
    contact = '',
    title = '가정통신문',
    greeting = '',
    intro = '',
    bodyLines = [],
    table = null,
    closing = '',
    slip = null,
    schoolTemplate = null,
  } = payload;

  const tpl = schoolTemplate && typeof schoolTemplate === 'object' ? schoolTemplate : null;
  const useCustomTpl = Boolean(tpl && (paperStyle === 'school' || tpl.alwaysApplyHeader));
  const customHex = (tpl && tpl.accentColor ? String(tpl.accentColor).replace('#', '').trim().toUpperCase() : '');
  const validHex = /^[0-9A-F]{6}$/.test(customHex) ? customHex : '1E3A8A';

  const palette = useCustomTpl
    ? { accent: validHex, fill: 'F8FAFC', titleBg: 'F1F5F9', border: validHex }
    : paperStyle === 'modern'
      ? { accent: '0F766E', fill: 'ECFEFF', titleBg: 'F0FDFA', border: '0F766E' }
      : paperStyle === 'warm'
        ? { accent: 'B45309', fill: 'FFFBEB', titleBg: 'FEF3C7', border: 'D97706' }
        : { accent: '1E3A8A', fill: 'F1F5F9', titleBg: 'F8FAFC', border: '334155' };

  const blocks = [];
  const mediaFiles = []; // { rId, zipPath, ext, mime, data }

  // 1. 상단 학교 고유 배너 이미지 또는 교표·슬로건 + "가 정 통 신 문" 배너
  let bannerEmbedded = false;
  if (useCustomTpl && tpl.bannerImagePath && fs.existsSync(tpl.bannerImagePath)) {
    try {
      const imgBuf = fs.readFileSync(tpl.bannerImagePath);
      const dim = getImageDimensions(imgBuf);
      const ext = dim.ext === 'jpeg' ? 'jpg' : 'png';
      const rId = `rIdImg${mediaFiles.length + 1}`;
      mediaFiles.push({ rId, zipPath: `word/media/banner.${ext}`, ext, mime: dim.mime, data: imgBuf });
      // 본문 폭(약 16.5cm = 5940000 EMU)에 비율 맞춰 삽입 (최대 높이 3.2cm)
      const maxW = 5940000;
      const maxH = 1250000;
      let cx = maxW;
      let cy = Math.round(maxW * (dim.height / Math.max(1, dim.width)));
      if (cy > maxH) {
        cy = maxH;
        cx = Math.round(maxH * (dim.width / Math.max(1, dim.height)));
      }
      blocks.push(makeInlineImagePara(rId, cx, cy, mediaFiles.length, 'center'));
      bannerEmbedded = true;
    } catch {
      bannerEmbedded = false;
    }
  }

  if (!bannerEmbedded) {
    if (useCustomTpl && tpl.motto) {
      blocks.push(makeNoticePara(tpl.motto, {
        bold: false,
        size: 18,
        align: 'center',
        spaceBefore: 0,
        spaceAfter: 25,
        color: '475569',
      }));
    }
    if (useCustomTpl && tpl.logoImagePath && fs.existsSync(tpl.logoImagePath)) {
      try {
        const logoBuf = fs.readFileSync(tpl.logoImagePath);
        const dim = getImageDimensions(logoBuf);
        const ext = dim.ext === 'jpeg' ? 'jpg' : 'png';
        const rId = `rIdImg${mediaFiles.length + 1}`;
        mediaFiles.push({ rId, zipPath: `word/media/logo.${ext}`, ext, mime: dim.mime, data: logoBuf });
        const maxH = 460000; // ~1.28cm
        const cy = maxH;
        const cx = Math.min(900000, Math.round(maxH * (dim.width / Math.max(1, dim.height))));
        blocks.push(makeInlineImagePara(rId, cx, cy, mediaFiles.length, 'center'));
      } catch {
        // ignore
      }
    }
    blocks.push(makeNoticePara('가  정  통  신  문', {
      bold: true,
      size: 36,
      align: 'center',
      spaceBefore: 0,
      spaceAfter: 60,
      color: palette.accent,
      bottomBorder: { val: paperStyle === 'classic' || useCustomTpl ? 'double' : 'single', sz: 14, space: 6, color: palette.border },
    }));
  }

  // 2. 발행 메타 바 (학교명 / 발행번호 / 담당·연락처 / 수신)
  const metaRows = [
    {
      __kv: true,
      cells: [
        '학 교 명',
        schoolName || '○○고등학교',
        '발행번호',
        noticeNo || '제 2026-  호',
      ],
    },
    {
      __kv: true,
      cells: [
        '수    신',
        target || '전교생 학부모님',
        '담당/문의',
        [department, contact].filter(Boolean).join(' · ') || '담당부서',
      ],
    },
  ];
  blocks.push(makeNoticeTable(null, metaRows, [1450, 3230, 1450, 3230], ['center', 'left', 'center', 'left'], palette.fill, palette.border));
  blocks.push(makeNoticePara('', { size: 10, spaceBefore: 30, spaceAfter: 30 }));

  // 3. 제목 박스
  blocks.push(makeNoticePara(title || '가정통신문', {
    bold: true,
    size: 26,
    align: 'center',
    spaceBefore: 80,
    spaceAfter: 100,
    color: '0F172A',
    shadingFill: palette.titleBg,
    topBorder: { val: 'single', sz: 6, space: 6, color: palette.border },
    bottomBorder: { val: 'single', sz: 6, space: 6, color: palette.border },
  }));

  // 4. 계절 인사말 & 도입 문단
  if (greeting) {
    blocks.push(makeNoticePara(`  ${greeting}`, {
      size: 20,
      spaceBefore: 60,
      spaceAfter: 50,
      lineSpacing: 320,
    }));
  }
  if (intro) {
    blocks.push(makeNoticePara(`  ${intro}`, {
      size: 20,
      spaceBefore: 20,
      spaceAfter: 80,
      lineSpacing: 320,
    }));
  }

  // 5. 본문 줄
  for (const rawLine of bodyLines) {
    const raw = String(rawLine || '');
    const trimmed = raw.trim();
    if (!trimmed) {
      blocks.push(makeNoticePara('', { size: 10, spaceBefore: 15, spaceAfter: 15 }));
      continue;
    }
    const leadSpaces = (raw.match(/^ +/) || [''])[0].length;
    const isMajor = /^(?:□|■|【|\d+\.)/.test(trimmed);
    const isSub = /^(?:○|◦|•|·|[-*])/.test(trimmed);
    blocks.push(makeNoticePara(trimmed, {
      bold: isMajor,
      size: isMajor ? 21 : 20,
      indentLeft: isSub ? Math.max(240, leadSpaces * 100) : leadSpaces * 100,
      spaceBefore: isMajor ? 75 : 25,
      spaceAfter: 35,
      color: isMajor ? '0F172A' : '1C1917',
    }));
  }

  // 6. 본문 표 (납부내역 / 개인정보 고지 / 설문 문항)
  if (table && Array.isArray(table.rows) && table.rows.length > 0) {
    blocks.push(makeNoticePara('', { size: 10, spaceBefore: 25, spaceAfter: 25 }));
    blocks.push(makeNoticeTable(
      table.headers || null,
      table.rows,
      table.colWidths || [2200, 7160],
      table.alignments || [],
      palette.fill,
      palette.border,
    ));
    blocks.push(makeNoticePara('', { size: 10, spaceBefore: 25, spaceAfter: 25 }));
  }

  // 7. 맺음말 + 발행일 + 학교장 발신명의
  if (closing) {
    blocks.push(makeNoticePara(`  ${closing}`, {
      size: 20,
      spaceBefore: 80,
      spaceAfter: 80,
    }));
  }

  blocks.push(makeNoticePara(issueDate || '', {
    size: 21,
    align: 'center',
    spaceBefore: 110,
    spaceAfter: 50,
  }));

  const senderDisplay = showStampHint ? `${senderTitle}   [직인 생략]` : senderTitle;
  blocks.push(makeNoticePara(senderDisplay, {
    bold: true,
    size: 28,
    align: 'center',
    spaceBefore: 40,
    spaceAfter: 140,
    color: '0F172A',
  }));

  // 8. 절취선 + 회신서 (선택)
  if (slip && slip.mode && slip.mode !== 'none') {
    blocks.push(makeNoticePara('✂  자  르  는  선  ✂', {
      size: 16,
      align: 'center',
      color: '64748B',
      spaceBefore: 100,
      spaceAfter: 90,
      topBorder: { val: 'dashed', sz: 8, space: 6, color: '64748B' },
    }));

    blocks.push(makeNoticePara(slip.title || `${title} 회신서`, {
      bold: true,
      size: 24,
      align: 'center',
      spaceBefore: 40,
      spaceAfter: 50,
      color: palette.accent,
    }));

    if (slip.deadline || slip.submitTo) {
      const infoText = [
        slip.deadline ? `제출 기한: ${slip.deadline}까지` : '',
        slip.submitTo ? `제출처: ${slip.submitTo}` : '',
      ].filter(Boolean).join('   |   ');
      blocks.push(makeNoticePara(infoText, {
        size: 18,
        align: 'right',
        color: '475569',
        spaceBefore: 0,
        spaceAfter: 50,
      }));
    }

    const slipRows = [
      { __kv: true, cells: ['학생 정보', '(     )학년  (     )반  (     )번    성명: ____________________'] },
    ];

    if (slip.mode === 'apply') {
      slipRows.push({ __kv: true, cells: ['참가 여부', '□ 참가합니다          □ 참가하지 않습니다 (사유: __________________)'] });
      slipRows.push({ __kv: true, cells: ['비고 / 특이사항', slip.note || '건강상 특이사항·알레르기·희망 강좌 등 기재'] });
    } else if (slip.mode === 'consent') {
      slipRows.push({ __kv: true, cells: ['동의 여부', '위 내용을 충분히 이해하였으며, 수집·이용(제공)에   □ 동의함    □ 동의하지 않음'] });
      if (slip.note) {
        slipRows.push({ __kv: true, cells: ['안내 사항', slip.note] });
      }
    } else if (slip.mode === 'consult') {
      slipRows.push({ __kv: true, cells: ['상담 방법', '□ 대면(방문) 상담      □ 전화 상담      □ 온라인 상담      □ 상담 미희망'] });
      slipRows.push({ __kv: true, cells: ['희망 일시', '1지망:     월     일 (    :    )     /     2지망:     월     일 (    :    )'] });
      slipRows.push({ __kv: true, cells: ['상담 희망 내용', '(자유롭게 적어 주세요)  연락처: 010-________-________'] });
    } else if (slip.mode === 'survey') {
      const qs = Array.isArray(slip.questions) ? slip.questions : [];
      qs.forEach((item, idx) => {
        const optChoice = String(item.opts || '')
          .split(/\s*\/\s*/)
          .filter(Boolean)
          .map((o) => `□ ${o}`)
          .join('   ');
        slipRows.push({
          __kv: true,
          cells: [`문항 ${idx + 1}`, `${item.q || ''}\n${optChoice || '답변: _________________________________'}`],
        });
      });
    }

    slipRows.push({
      __kv: true,
      cells: ['보호자 확인', '보호자 성명: __________________ (서명 또는 인)    /    연락처: __________________'],
    });

    blocks.push(makeNoticeTable(null, slipRows, [1900, 7460], ['center', 'left'], palette.fill, palette.border));

    blocks.push(makeNoticePara(`${senderTitle} 귀하`, {
      bold: true,
      size: 21,
      align: 'right',
      spaceBefore: 80,
      spaceAfter: 20,
    }));
  }

  // 9. 학교 고유 하단 푸터 (주소·전화·팩스·홈페이지)
  if (useCustomTpl && tpl.footerInfo) {
    blocks.push(makeNoticePara(tpl.footerInfo, {
      size: 16,
      align: 'center',
      color: '64748B',
      spaceBefore: 120,
      spaceAfter: 0,
      topBorder: { val: 'single', sz: 4, space: 5, color: 'CBD5E1' },
    }));
  }

  const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + '<w:body>'
    + blocks.join('')
    + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="960" w:right="1150" w:bottom="960" w:left="1150"/></w:sectPr>'
    + '</w:body></w:document>';

  const imgExts = Array.from(new Set(mediaFiles.map((m) => m.ext)));
  const extDefaults = imgExts.map((ext) => {
    const ct = ext === 'jpg' ? 'image/jpeg' : 'image/png';
    return `<Default Extension="${ext}" ContentType="${ct}"/>`;
  }).join('');

  const contentTypesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + extDefaults
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '</Types>';

  const relsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '</Relationships>';

  const zipEntries = [
    { name: '[Content_Types].xml', data: contentTypesXml },
    { name: '_rels/.rels', data: relsXml },
    { name: 'word/document.xml', data: documentXml },
  ];

  if (mediaFiles.length > 0) {
    const docRelsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + mediaFiles.map((m) => `<Relationship Id="${m.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${m.zipPath.replace(/^word\//, '')}"/>`).join('')
      + '</Relationships>';
    zipEntries.push({ name: 'word/_rels/document.xml.rels', data: docRelsXml });
    for (const m of mediaFiles) {
      zipEntries.push({ name: m.zipPath, data: m.data });
    }
  }

  return createZipBuffer(zipEntries);
}

// ==================== K-에듀파인 발송 내부기안 텍스트 자동 생성 ====================
function buildEdufineNoticeDraftText({ title = '', target = '', noticeNo = '', bodySummary = '', schoolName = '' } = {}) {
  const cleanTitle = String(title || '가정통신문').trim();
  const cleanTarget = String(target || '전교생 학부모').trim();
  const summaryLines = String(bodySummary || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('□') || l.startsWith('■'))
    .map((l) => l.replace(/^[□■]\s*/, ''))
    .slice(0, 4);

  const summaryText = summaryLines.length > 0
    ? summaryLines.join(', ')
    : `${cleanTitle} 관련 세부 안내 사항(붙임 참조)`;

  const draftTitle = cleanTitle.includes('가정통신문')
    ? `${cleanTitle} 발송`
    : `${cleanTitle} 가정통신문 발송`;

  const lines = [
    '1. 관련: 2026학년도 학교교육과정 운영 계획',
    `2. ${cleanTarget}에게 「${cleanTitle}」을(를) 안내하고자 붙임과 같이 가정통신문을 발송하고자 합니다.`,
    `  가. 발송 대상: ${cleanTarget}`,
    `  나. 발송 방법: 학교알리미(모바일 가정통신문), 학교 홈페이지 게시 및 서면 배부${noticeNo ? ` (${noticeNo})` : ''}`,
    `  다. 주요 내용: ${summaryText}`,
    '',
    `붙임  ${cleanTitle} 가정통신문(${schoolName || '본교'}) 1부.  끝.`,
  ];

  return {
    draftTitle,
    draftBody: lines.join('\n'),
  };
}

// ==================== Gemini API 가정통신문 초안 생성 · 대화 수정 · 다국어 요약 ====================
function buildNoticeAiPrompt({ noticeType, prompt, profile, currentData, mode }) {
  const schoolName = (profile && profile.schoolName) || '○○고등학교';
  const department = (profile && profile.department) || '교무기획부';
  const schoolInfo = `학교명: ${schoolName}, 담당부서: ${department}`;

  if (mode === 'chat') {
    return [
      '당신은 대한민국 초·중·고등학교 교사를 돕는 가정통신문 전문 에디터입니다.',
      `[${schoolInfo}]`,
      '학부모에게 전달하는 따뜻하고 정중하며 명확한 문체로 사용자의 수정 요청을 정확히 반영하세요.',
      '- 본문 항목 계층은 □ (대항목) /   ○ (세부항목) /     - (보조설명) 형식을 유지하세요.',
      '- 날짜 표기는 "2026. 12. 18.(금)" 형식을 지키세요.',
      '- 반드시 아래 순수 JSON 객체만 출력하세요 (코드펜스 금지):',
      '{"title":"수정된 제목","greeting":"수정된 계절 인사말","intro":"수정된 도입 문단","body":"수정된 본문 전체(□/○ 계층)","closing":"수정된 맺음말","reply":"사용자에게 보여줄 1줄 수정 완료 안내"}',
      '',
      `[현재 제목]\n${(currentData && currentData.title) || ''}`,
      `[현재 인사말]\n${(currentData && currentData.greeting) || ''}`,
      `[현재 도입]\n${(currentData && currentData.intro) || ''}`,
      `[현재 본문]\n${(currentData && currentData.body) || ''}`,
      `[현재 맺음말]\n${(currentData && currentData.closing) || ''}`,
      '',
      `[사용자 수정 요청]\n${String(prompt || '')}`,
    ].join('\n');
  }

  if (mode === 'translate') {
    return [
      '당신은 대한민국 학교 다문화 가정을 위한 가정통신문 요약 번역 전문가입니다.',
      '아래 한국어 가정통신문의 핵심 내용(일시·장소·준비물·마감일·문의 등)을 3~4줄로 간결하게 요약하여 영어(English), 중국어(中文), 베트남어(Tiếng Việt)로 각각 작성해 주세요.',
      '- 반드시 아래 순수 JSON 객체만 출력하세요 (코드펜스 금지):',
      '{"summaryBlock":"※ 다문화 가정 핵심 안내 (Summary)\\n[English] ...\\n[中文] ...\\n[Tiếng Việt] ...","reply":"영어·중국어·베트남어 핵심 안내 문구를 본문 하단에 추가했습니다."}',
      '',
      `[제목]\n${(currentData && currentData.title) || ''}`,
      `[본문]\n${(currentData && currentData.body) || ''}`,
    ].join('\n');
  }

  const schemas = {
    general: '{"title":"가정통신문 제목","target":"전교생 학부모님","greeting":"계절감 있는 정중한 인사말 2문장","intro":"안내 취지 도입 문단 1~2문장","body":"□ 항목1\\n  ○ 세부내용\\n□ 항목2\\n  ○ 세부내용","closing":"따뜻한 맺음말 1문장","slipMode":"none 또는 apply 또는 consult","slipTitle":"회신서 제목(없으면 빈 문자열)","slipDeadline":"마감일(없으면 빈 문자열)"}',
    consent: '{"title":"체험·행사 안내 및 신청 제목","target":"해당 학년 학부모님","greeting":"계절 인사말","intro":"도입 문단","body":"□ 일시: ...\\n□ 장소: ...\\n□ 대상: ...\\n□ 준비물: ...\\n□ 안전 대책: ...","closing":"맺음말","slipMode":"apply","slipTitle":"참가 신청서 제목","slipDeadline":"2026. 12. 18.(금)","slipNote":"회신서 유의사항"}',
    survey: '{"title":"설문·수요조사 제목","target":"전교생 학부모님","greeting":"계절 인사말","intro":"도입 문단","body":"□ 조사 기간: ...\\n□ 조사 대상: ...\\n□ 참여 방법: ...","questions":[{"q":"질문 1","opts":"선택지1 / 선택지2 / 선택지3"}],"closing":"맺음말","slipMode":"survey","slipTitle":"설문 회신서 제목","slipDeadline":"2026. 12. 18.(금)"}',
    privacy: '{"title":"개인정보 수집·이용 동의서 제목","target":"전교생 학부모님","greeting":"계절 인사말","intro":"개인정보 보호법 근거 도입 문단","purpose":"수집·이용 목적","items":"수집 항목","retention":"보유 및 이용 기간","thirdParty":"제3자 제공 사항(없으면 해당 없음)","refusalNotice":"동의 거부 권리 및 불이익 안내","closing":"맺음말","slipMode":"consent","slipTitle":"개인정보 수집·이용 동의서","slipDeadline":"2026. 12. 18.(금)"}',
    payment: '{"title":"수익자부담경비 납부 안내 제목","target":"해당 학부모님","greeting":"계절 인사말","intro":"납부 안내 도입 문단","items":[{"name":"항목명","unit":"1인","qty":1,"unitPrice":10000,"note":"비고"}],"dueDate":"이체 일정","payMethod":"스쿨뱅킹(CMS) 자동이체","supportNote":"교육비 지원 대상자 안내","refundNote":"환불 규정 안내","closing":"맺음말"}',
  };

  return [
    '당신은 대한민국 초·중·고등학교 교사의 가정통신문 작성을 돕는 교육행정 전문 에디터입니다.',
    `[${schoolInfo}]`,
    `가정통신문 유형: ${noticeType}`,
    '사용자의 메모를 바탕으로 학부모에게 바로 발송할 수 있는 따뜻하고 품격 있으며 가독성 높은 가정통신문을 작성해 주세요.',
    '규칙:',
    '1. 반드시 아래 JSON 스키마에 맞는 순수 JSON 객체 하나만 출력하세요 (코드펜스·설명 금지).',
    '2. 본문은 □ (대항목) /   ○ (세부항목) 계층과 한국 학교 날짜 표기(2026. 12. 18.(금))를 준수하세요.',
    '3. 수익자부담(payment)의 qty, unitPrice는 반드시 숫자(Number)로 작성하세요.',
    `JSON 스키마: ${schemas[noticeType] || schemas.general}`,
    '',
    '[사용자 요청 메모]',
    String(prompt || ''),
  ].join('\n');
}

async function generateNoticeAiDraft({ apiKey, model = 'auto', noticeType = 'general', prompt = '', profile = {}, currentData = {}, mode = 'draft' }) {
  const key = String(apiKey || '').trim();
  if (!key) {
    return { ok: false, error: 'Gemini API 키가 비어 있습니다. 좌측 하단 [✨ AI]에서 무료 Gemini API 키를 입력해 주세요.' };
  }
  if (mode !== 'translate' && !String(prompt || '').trim()) {
    return { ok: false, error: '작성할 내용 메모를 먼저 입력해 주세요.' };
  }

  const fullPrompt = buildNoticeAiPrompt({ noticeType, prompt, profile, currentData, mode });
  let modelsToTry = [];
  if (!model || model === 'auto') {
    const live = await listGeminiModels(key);
    if (live.ok && live.models.length > 0) {
      modelsToTry = live.models.slice(0, 3).map((m) => m.id);
    }
    modelsToTry.push('gemini-2.5-flash', 'gemini-2.0-flash');
  } else {
    modelsToTry = [model, 'gemini-2.5-flash', 'gemini-2.0-flash'];
  }
  modelsToTry = modelsToTry.filter((v, i, a) => v && a.indexOf(v) === i);

  let lastErr = 'AI 호출에 실패했습니다.';
  for (const mdl of modelsToTry) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mdl)}:generateContent?key=${encodeURIComponent(key)}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);

      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: fullPrompt }] }],
          generationConfig: {
            temperature: mode === 'chat' || mode === 'translate' ? 0.3 : 0.5,
            responseMimeType: 'application/json',
          },
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      const json = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const msg = (json && json.error && json.error.message) || `HTTP ${resp.status}`;
        lastErr = `Gemini API 오류 (${mdl}): ${msg}`;
        if (resp.status === 400 || resp.status === 401 || resp.status === 403) {
          return { ok: false, error: `API 키를 확인해 주세요 (${msg})` };
        }
        continue;
      }

      const outText = json
        && json.candidates
        && json.candidates[0]
        && json.candidates[0].content
        && Array.isArray(json.candidates[0].content.parts)
        ? json.candidates[0].content.parts.map((p) => p.text || '').join('\n').trim()
        : '';

      if (!outText) {
        lastErr = 'AI가 빈 응답을 반환했습니다.';
        continue;
      }

      const parsed = extractJsonObject(outText);
      return { ok: true, model: mdl, data: parsed };
    } catch (err) {
      lastErr = err && err.name === 'AbortError'
        ? 'AI 응답 시간이 초과되었습니다(25초). 네트워크 상태를 확인해 주세요.'
        : `네트워크 오류: ${err.message}`;
    }
  }

  return { ok: false, error: lastErr };
}

module.exports = {
  buildNoticeDocxBuffer,
  buildEdufineNoticeDraftText,
  generateNoticeAiDraft,
};
