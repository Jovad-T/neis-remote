/**
 * K-에듀파인 외부 설치형 한글 기안기(WXSClient.exe) COM 자동 입력 브리지 (Windows 전용)
 * - 콘솔 창이 전혀 뜨지 않도록 windowsHide: true + -WindowStyle Hidden 으로 실행
 * - 한글·특수문자·전각 공백(\u3000) 깨짐 방지를 위해 UTF-8 임시 JSON 파일로 데이터 전달
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const RAW_SCRIPT_PATH = path.join(__dirname, 'wxsAutoFill.ps1');
const SCRIPT_PATH = RAW_SCRIPT_PATH.includes('app.asar')
  ? RAW_SCRIPT_PATH.replace('app.asar', 'app.asar.unpacked')
  : RAW_SCRIPT_PATH;

function runPsScript(args, timeoutMs = 18000) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32' || !fs.existsSync(SCRIPT_PATH)) {
      resolve({ ok: false, reason: 'unsupported_platform' });
      return;
    }

    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT_PATH, ...args],
      {
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        encoding: 'utf8',
      },
      (err, stdout) => {
        const text = String(stdout || '').trim();
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const lastLine = lines.length > 0 ? lines[lines.length - 1] : '';
        try {
          if (lastLine) {
            resolve(JSON.parse(lastLine));
            return;
          }
        } catch {
          // ignore parse error
        }
        resolve({ ok: false, error: err ? err.message : 'no_output', raw: text.slice(0, 300) });
      },
    );
  });
}

async function listWxsWindowHwnds() {
  const res = await runPsScript(['-Mode', 'list'], 12000);
  return (res && res.ok && Array.isArray(res.hwnds)) ? res.hwnds : [];
}

async function autoFillWxsDraft({ title = '', bodyText = '', bodyBlocks = null, formName = '', excludeHwnds = [], timeoutMs = 14000 } = {}) {
  if (process.platform !== 'win32') return { ok: false, reason: 'not_win32' };
  const tmpFile = path.join(os.tmpdir(), `neis-remote-wxs-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.json`);
  try {
    fs.writeFileSync(
      tmpFile,
      JSON.stringify({ title, bodyText, bodyBlocks, formName, excludeHwnds, timeoutMs }),
      'utf8',
    );
    return await runPsScript(['-Mode', 'fill', '-PayloadPath', tmpFile], timeoutMs + 10000);
  } catch (err) {
    return { ok: false, error: err ? err.message : String(err) };
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore
    }
  }
}

module.exports = {
  listWxsWindowHwnds,
  autoFillWxsDraft,
};
