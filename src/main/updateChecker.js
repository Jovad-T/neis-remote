/**
 * GitHub Releases 기반 자동 업데이트 확인 & 직접 다운로드 모듈 (외부 의존성 없음)
 * - 저장소: https://github.com/Jovad-T/neis-remote/releases
 * - 최신 릴리즈 태그(tag_name)와 현재 package.json version을 SemVer 비교
 * - Windows 배포용 .exe 에셋(Setup / Portable) 자동 매칭 및 진행률 표시 직접 다운로드
 */

const fs = require('fs');
const path = require('path');
const https = require('https');

const GITHUB_OWNER = 'Jovad-T';
const GITHUB_REPO = 'neis-remote';
const LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`;
const RELEASES_PAGE_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;

function normalizeVersion(raw) {
  const s = String(raw || '').trim().replace(/^v/i, '');
  const m = s.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return [0, 0, 0];
  return [
    parseInt(m[1] || '0', 10) || 0,
    parseInt(m[2] || '0', 10) || 0,
    parseInt(m[3] || '0', 10) || 0,
  ];
}

/**
 * SemVer 비교: a > b 이면 1, a < b 이면 -1, 같으면 0
 */
function compareSemver(a, b) {
  const va = normalizeVersion(a);
  const vb = normalizeVersion(b);
  for (let i = 0; i < 3; i++) {
    if (va[i] > vb[i]) return 1;
    if (va[i] < vb[i]) return -1;
  }
  return 0;
}

function fetchJson(url, { userAgent = 'my-neis-remote', timeoutMs = 8000 } = {}, redirectsLeft = 4) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': userAgent,
          Accept: 'application/vnd.github+json',
        },
        timeout: timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          fetchJson(nextUrl, { userAgent, timeoutMs }, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (status === 404) {
            resolve({ __notFound: true });
            return;
          }
          if (status < 200 || status >= 300) {
            reject(new Error(`GitHub API HTTP ${status}`));
            return;
          }
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('업데이트 확인 시간 초과'));
    });
    req.on('error', reject);
  });
}

function pickBestWindowsAsset(assets = [], preferInstaller = true) {
  const exeAssets = (Array.isArray(assets) ? assets : []).filter(
    (a) => a && typeof a.name === 'string' && /\.exe$/i.test(a.name) && !/blockmap|uninstaller/i.test(a.name) && a.browser_download_url,
  );
  if (exeAssets.length === 0) return null;

  const setupAsset = exeAssets.find((a) => /setup|installer/i.test(a.name));
  const portableAsset = exeAssets.find((a) => !/setup|installer/i.test(a.name));
  if (preferInstaller) {
    return setupAsset || portableAsset || exeAssets[0];
  }
  return portableAsset || setupAsset || exeAssets[0];
}

async function checkLatestGithubRelease({ currentVersion = '1.0.0', execPath = '' } = {}) {
  const cleanCur = String(currentVersion || '1.0.0').replace(/^v/i, '').trim();
  const ua = `my-neis-remote/${cleanCur}`;
  const data = await fetchJson(LATEST_RELEASE_API, { userAgent: ua, timeoutMs: 8000 });

  if (!data || data.__notFound) {
    return {
      ok: true,
      hasUpdate: false,
      currentVersion: cleanCur,
      latestVersion: cleanCur,
      releaseName: '',
      releaseNotes: '',
      releaseUrl: RELEASES_PAGE_URL,
      downloadUrl: '',
      assetName: '',
      assetSize: 0,
    };
  }

  const latestRaw = String(data.tag_name || data.name || '').trim();
  const latestClean = latestRaw.replace(/^v/i, '').trim();
  const hasUpdate = Boolean(latestClean && compareSemver(latestClean, cleanCur) > 0);

  // 현재 실행 중인 앱이 설치 경로(AppData\Local\Programs 등)면 Setup.exe 우선, 아니면 포터블 .exe 우선
  const preferInstaller = !execPath || /programs|program files/i.test(execPath);
  const picked = pickBestWindowsAsset(data.assets, preferInstaller);

  return {
    ok: true,
    hasUpdate,
    currentVersion: cleanCur,
    latestVersion: latestClean || cleanCur,
    releaseName: String(data.name || data.tag_name || '').trim(),
    releaseNotes: String(data.body || '').trim().slice(0, 600),
    releaseUrl: String(data.html_url || RELEASES_PAGE_URL),
    downloadUrl: picked ? String(picked.browser_download_url) : '',
    assetName: picked ? String(picked.name) : '',
    assetSize: picked ? Number(picked.size) || 0 : 0,
  };
}

function downloadFileWithProgress(url, destPath, { userAgent = 'my-neis-remote', onProgress = null } = {}, redirectsLeft = 6) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: { 'User-Agent': userAgent },
        timeout: 30000,
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          downloadFileWithProgress(nextUrl, destPath, { userAgent, onProgress }, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`다운로드 실패 (HTTP ${status})`));
          return;
        }

        const totalBytes = parseInt(res.headers['content-length'] || '0', 10) || 0;
        const tmpPath = `${destPath}.download`;
        const ws = fs.createWriteStream(tmpPath);
        let received = 0;
        let lastEmit = 0;

        res.on('data', (chunk) => {
          received += chunk.length;
          if (typeof onProgress === 'function') {
            const now = Date.now();
            if (now - lastEmit >= 120 || (totalBytes > 0 && received >= totalBytes)) {
              lastEmit = now;
              const pct = totalBytes > 0 ? Math.min(100, Math.round((received / totalBytes) * 100)) : 0;
              onProgress({ received, total: totalBytes, percent: pct });
            }
          }
        });

        ws.on('finish', () => {
          ws.close(() => {
            try {
              if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
              fs.renameSync(tmpPath, destPath);
              resolve({ ok: true, filePath: destPath, bytes: received });
            } catch (err) {
              reject(err);
            }
          });
        });

        const fail = (err) => {
          ws.destroy();
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
          } catch {
            // ignore
          }
          reject(err);
        };
        res.on('error', fail);
        ws.on('error', fail);
        res.pipe(ws);
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('다운로드 시간 초과'));
    });
    req.on('error', reject);
  });
}

module.exports = {
  GITHUB_OWNER,
  GITHUB_REPO,
  RELEASES_PAGE_URL,
  compareSemver,
  pickBestWindowsAsset,
  checkLatestGithubRelease,
  downloadFileWithProgress,
};
