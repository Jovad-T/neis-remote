param(
  [string]$Mode = "fill",
  [string]$PayloadPath = ""
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

if ($Mode -eq "list") {
    $hasProc = Get-Process -Name "WXSClient" -ErrorAction SilentlyContinue
    if (-not $hasProc) {
        Write-Output '{"ok":true,"hwnds":[]}'
        exit 0
    }
}

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public class WxsComHelper {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumChildWindows(IntPtr hWndParent, EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern uint RegisterWindowMessage(string lpString);

    [DllImport("user32.dll")]
    public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);

    [DllImport("oleacc.dll")]
    public static extern int ObjectFromLresult(UIntPtr lResult, ref Guid riid, IntPtr wParam, [MarshalAs(UnmanagedType.IDispatch)] out object ppvObject);

    public class WxsWinInfo {
        public long Hwnd;
        public string Title;
        public IntPtr IeHwnd;
    }

    public static List<WxsWinInfo> GetWxsDraftWindows() {
        var result = new List<WxsWinInfo>();
        EnumWindows((h, l) => {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            try {
                var p = System.Diagnostics.Process.GetProcessById((int)pid);
                if (!p.ProcessName.Equals("WXSClient", StringComparison.OrdinalIgnoreCase)) return true;
                var cls = new StringBuilder(128);
                GetClassName(h, cls, 128);
                if (cls.ToString() != "#32770") return true;
                var sb = new StringBuilder(256);
                GetWindowText(h, sb, 256);
                string title = sb.ToString();
                if (string.IsNullOrWhiteSpace(title)) return true;

                IntPtr ieHwnd = IntPtr.Zero;
                EnumChildWindows(h, (ch, cl) => {
                    var csb = new StringBuilder(128);
                    GetClassName(ch, csb, 128);
                    if (csb.ToString() == "Internet Explorer_Server") {
                        ieHwnd = ch;
                        return false;
                    }
                    return true;
                }, IntPtr.Zero);

                result.Add(new WxsWinInfo { Hwnd = h.ToInt64(), Title = title, IeHwnd = ieHwnd });
            } catch {}
            return true;
        }, IntPtr.Zero);
        return result;
    }

    public static object GetHtmlDoc(IntPtr ieHwnd) {
        if (ieHwnd == IntPtr.Zero) return null;
        uint msg = RegisterWindowMessage("WM_HTML_GETOBJECT");
        UIntPtr lRes;
        IntPtr r = SendMessageTimeout(ieHwnd, msg, UIntPtr.Zero, IntPtr.Zero, 2, 2000, out lRes);
        if (r == IntPtr.Zero || lRes == UIntPtr.Zero) return null;
        Guid iid = new Guid("332C4425-26CB-11D0-B483-00C04FD90119"); // IHTMLDocument2
        object doc = null;
        int hr = ObjectFromLresult(lRes, ref iid, IntPtr.Zero, out doc);
        return hr == 0 ? doc : null;
    }
}
"@

if ($Mode -eq "list") {
    $wins = [WxsComHelper]::GetWxsDraftWindows()
    $hwnds = @()
    foreach ($w in $wins) { $hwnds += $w.Hwnd }
    $out = @{ ok = $true; hwnds = $hwnds }
    Write-Output ($out | ConvertTo-Json -Compress)
    exit 0
}

if (-not $PayloadPath -or -not (Test-Path -LiteralPath $PayloadPath)) {
    Write-Output (@{ ok = $false; error = "Payload file missing" } | ConvertTo-Json -Compress)
    exit 0
}

$payloadRaw = [System.IO.File]::ReadAllText($PayloadPath, [System.Text.Encoding]::UTF8)
$payload = $payloadRaw | ConvertFrom-Json

$docTitle = if ($null -ne $payload.title) { [string]$payload.title } else { "" }
$bodyText = if ($null -ne $payload.bodyText) { [string]$payload.bodyText } else { "" }
$bodyBlocks = $payload.bodyBlocks
$timeoutMs = if ($payload.timeoutMs) { [int]$payload.timeoutMs } else { 15000 }
$excludeSet = New-Object 'System.Collections.Generic.HashSet[long]'
if ($null -ne $payload.excludeHwnds) {
    foreach ($h in $payload.excludeHwnds) {
        [void]$excludeSet.Add([long]$h)
    }
}

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$targetWin = $null

# 1단계: 새로 열린 WXSClient 기안창 탐지 (최대 timeoutMs)
while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
    $wins = [WxsComHelper]::GetWxsDraftWindows()
    foreach ($w in $wins) {
        if (-not $excludeSet.Contains($w.Hwnd) -and $w.IeHwnd -ne [IntPtr]::Zero) {
            $targetWin = $w
            break
        }
    }
    if ($null -ne $targetWin) { break }
    Start-Sleep -Milliseconds 180
}

if ($null -eq $targetWin) {
    Write-Output (@{ ok = $false; reason = "no_new_wxs_window"; waitedMs = $sw.ElapsedMilliseconds } | ConvertTo-Json -Compress)
    exit 0
}

# 2단계: IE DOM과 editor1(HwpCtrl ActiveX)의 '본문' 필드가 로드될 때까지 대기 후 직접 입력
$filledTitle = $false
$filledBody = $false
$docObj = $null
$hwpCtrl = $null

while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
    try {
        $docObj = [WxsComHelper]::GetHtmlDoc($targetWin.IeHwnd)
        if ($null -ne $docObj) {
            # editor1 ActiveX 탐색 (frames[0..N])
            $frames = $docObj.frames
            for ($fi = 0; $fi -lt $frames.length; $fi++) {
                try {
                    $fd = $frames.item($fi).document
                    $edEl = $fd.getElementById("editor1")
                    if ($null -ne $edEl -and $null -ne $edEl.object) {
                        $cand = $edEl.object
                        $fl = ""
                        try { $fl = [string]$cand.GetFieldList(0, 0) } catch {}
                        if ($fl -and ($fl.Contains("본문") -or $fl.Contains("결재제목"))) {
                            $hwpCtrl = $cand
                            break
                        }
                    }
                } catch {}
            }
        }
    } catch {}

    if ($null -ne $hwpCtrl) { break }
    Start-Sleep -Milliseconds 220
}

if ($null -eq $docObj) {
    Write-Output (@{ ok = $false; reason = "ie_doc_unavailable"; windowTitle = $targetWin.Title; waitedMs = $sw.ElapsedMilliseconds } | ConvertTo-Json -Compress)
    exit 0
}

# 3단계: 외곽 K-에듀파인 제목(INPUT#Sj) 입력
if ($docTitle) {
    try {
        $sj = $docObj.getElementById("Sj")
        if ($null -ne $sj) {
            $sj.value = $docTitle
            try { $sj.fireEvent("onchange") | Out-Null } catch {}
            try { $sj.fireEvent("onkeyup") | Out-Null } catch {}
            $filledTitle = $true
        }
    } catch {}
}

function Invoke-HwpInsertText($hwp, [string]$txt) {
    if (-not $txt) { return }
    $crlf = ($txt -replace "`r`n", "`n") -replace "`n", "`r`n"
    $act = $hwp.CreateAction("InsertText")
    $set = $act.CreateSet()
    $act.GetDefault($set) | Out-Null
    $set.SetItem("Text", $crlf) | Out-Null
    $act.Execute($set) | Out-Null
}

function Invoke-HwpInsertTable($hwp, $tbl) {
    $headers = @()
    if ($null -ne $tbl.headers) {
        foreach ($h in $tbl.headers) { $headers += [string]$h }
    }
    $dataRows = @()
    if ($null -ne $tbl.rows) {
        foreach ($r in $tbl.rows) {
            $arr = @()
            foreach ($c in $r) { $arr += [string]$c }
            $dataRows += ,$arr
        }
    }
    $cols = if ($headers.Count -gt 0) { $headers.Count } elseif ($dataRows.Count -gt 0) { $dataRows[0].Count } else { 0 }
    if ($cols -le 0) { return $false }

    $allRows = @()
    if ($headers.Count -gt 0) { $allRows += ,$headers }
    foreach ($r in $dataRows) { $allRows += ,$r }
    $rowCount = $allRows.Count
    if ($rowCount -le 0) { return $false }

    # 열 너비 계산 (총 약 158mm = 44800 HWPUNIT — K-에듀파인 표준서식 본문폭 기준)
    $totalWidth = 44800
    $ratios = @()
    if ($null -ne $tbl.colRatios -and $tbl.colRatios.Count -eq $cols) {
        foreach ($rt in $tbl.colRatios) { $ratios += [double]$rt }
    } else {
        for ($i = 0; $i -lt $cols; $i++) { $ratios += (1.0 / $cols) }
    }
    $ratioSum = 0.0
    foreach ($rt in $ratios) { $ratioSum += $rt }
    if ($ratioSum -le 0) { $ratioSum = 1.0 }

    $colWidths = @()
    $accWidth = 0
    for ($i = 0; $i -lt $cols; $i++) {
        if ($i -eq ($cols - 1)) {
            $colWidths += ($totalWidth - $accWidth)
        } else {
            $w = [int][Math]::Round($totalWidth * ($ratios[$i] / $ratioSum))
            $colWidths += $w
            $accWidth += $w
        }
    }

    $alignments = @()
    if ($null -ne $tbl.alignments) {
        foreach ($a in $tbl.alignments) { $alignments += [string]$a }
    }

    # HWP 네이티브 표 생성
    $tAct = $hwp.CreateAction("TableCreate")
    $tSet = $tAct.CreateSet()
    $tAct.GetDefault($tSet) | Out-Null
    $tSet.SetItem("Rows", [int]$rowCount) | Out-Null
    $tSet.SetItem("Cols", [int]$cols) | Out-Null
    $tSet.SetItem("HeightType", 0) | Out-Null
    try {
        $tSet.SetItem("WidthType", 2) | Out-Null
        $tSet.SetItem("WidthValue", [int]$totalWidth) | Out-Null
        $colArr = $tSet.CreateItemArray("ColWidth", [int]$cols)
        for ($ci = 0; $ci -lt $cols; $ci++) {
            $colArr.SetItem($ci, [int]$colWidths[$ci]) | Out-Null
        }
    } catch {
        try { $tSet.SetItem("WidthType", 0) | Out-Null } catch {}
    }
    try {
        $tp = $tSet.Item("TableProperties")
        if ($null -eq $tp) { $tp = $tSet.CreateItemSet("TableProperties", "Table") }
        $tp.SetItem("TreatAsChar", 1) | Out-Null
        $tp.SetItem("Width", [int]$totalWidth) | Out-Null
        $tp.SetItem("CellMarginLeft", 567) | Out-Null
        $tp.SetItem("CellMarginRight", 567) | Out-Null
        $tp.SetItem("CellMarginTop", 425) | Out-Null
        $tp.SetItem("CellMarginBottom", 425) | Out-Null
    } catch {}
    $tAct.Execute($tSet) | Out-Null

    # 행 우선 셀 입력 (헤더 음영·굵게·가운데 정렬 + 데이터 열 정렬)
    $hasHeader = ($headers.Count -gt 0)
    for ($ri = 0; $ri -lt $rowCount; $ri++) {
        $rowArr = $allRows[$ri]
        for ($ci = 0; $ci -lt $cols; $ci++) {
            $cellVal = if ($ci -lt $rowArr.Count) { [string]$rowArr[$ci] } else { "" }

            if ($hasHeader -and $ri -eq 0) {
                try { $hwp.Run("ParagraphShapeAlignCenter") | Out-Null } catch {}
                try {
                    $hwp.Run("TableCellBlock") | Out-Null
                    $bfAct = $hwp.CreateAction("CellBorderFill")
                    $bfSet = $bfAct.CreateSet()
                    $bfAct.GetDefault($bfSet) | Out-Null
                    $fa = $bfSet.Item("FillAttr")
                    if ($null -eq $fa) { $fa = $bfSet.CreateItemSet("FillAttr", "DrawFillAttr") }
                    $fa.SetItem("Type", 1) | Out-Null
                    # RGB(232, 244, 242) -> BGR 0xF2F4E8 = 15922408
                    $fa.SetItem("WinBrushFaceColor", 15922408) | Out-Null
                    $fa.SetItem("WinBrushHatchColor", 15922408) | Out-Null
                    $fa.SetItem("WinBrushHatchStyle", -1) | Out-Null
                    $bfAct.Execute($bfSet) | Out-Null
                    $hwp.Run("Cancel") | Out-Null
                } catch {
                    try { $hwp.Run("Cancel") | Out-Null } catch {}
                }
                try {
                    $csAct = $hwp.CreateAction("CharShape")
                    $csSet = $csAct.CreateSet()
                    $csAct.GetDefault($csSet) | Out-Null
                    $csSet.SetItem("Bold", 1) | Out-Null
                    $csAct.Execute($csSet) | Out-Null
                } catch {}
            } else {
                $al = if ($ci -lt $alignments.Count) { $alignments[$ci] } else { "left" }
                try {
                    if ($al -eq "center") { $hwp.Run("ParagraphShapeAlignCenter") | Out-Null }
                    elseif ($al -eq "right") { $hwp.Run("ParagraphShapeAlignRight") | Out-Null }
                    else { $hwp.Run("ParagraphShapeAlignLeft") | Out-Null }
                } catch {}
            }

            if ($cellVal) {
                Invoke-HwpInsertText $hwp $cellVal
            }

            if (-not ($ri -eq ($rowCount - 1) -and $ci -eq ($cols - 1))) {
                $hwp.Run("TableRightCell") | Out-Null
            }
        }
    }

    # 표 개체(ParentCtrl)의 Properties에 직접 '글자처럼 취급(TreatAsChar=1)' + 위쪽 여백 0 적용
    $isTreatAsChar = $false
    try {
        $tblCtrl = $hwp.ParentCtrl
        if ($null -ne $tblCtrl -and $tblCtrl.CtrlID -eq "tbl") {
            $pr = $tblCtrl.Properties
            if ($null -ne $pr) {
                $pr.SetItem("TreatAsChar", 1) | Out-Null
                try { $pr.SetItem("OutsideMarginTop", 0) | Out-Null } catch {}
                try { $pr.SetItem("OutsideMarginBottom", 283) | Out-Null } catch {}
                $tblCtrl.Properties = $pr
                try {
                    $chk = $tblCtrl.Properties.Item("TreatAsChar")
                    if ([int]$chk -eq 1) { $isTreatAsChar = $true }
                } catch {}
            }
        }
    } catch {}

    # 보조: TablePropertyDialog 액션으로도 TreatAsChar=1 시도
    if (-not $isTreatAsChar) {
        try {
            $tpAct = $hwp.CreateAction("TablePropertyDialog")
            $tpSet = $tpAct.CreateSet()
            $tpAct.GetDefault($tpSet) | Out-Null
            $tpSet.SetItem("TreatAsChar", 1) | Out-Null
            try { $tpSet.SetItem("OutsideMarginTop", 0) | Out-Null } catch {}
            try { $tpSet.SetItem("OutsideMarginBottom", 283) | Out-Null } catch {}
            $tpAct.Execute($tpSet) | Out-Null
            try {
                $tblCtrl2 = $hwp.ParentCtrl
                if ($null -ne $tblCtrl2 -and [int]$tblCtrl2.Properties.Item("TreatAsChar") -eq 1) {
                    $isTreatAsChar = $true
                }
            } catch {}
        } catch {}
    }

    # 표 밖으로 빠져나오기
    $hwp.Run("CloseEx") | Out-Null

    # 만약 구형 HwpCtrl에서 끝내 TreatAsChar=0(자리 차지)로 남았다면,
    # CloseEx 직후 표 앵커가 놓인 빈 줄을 BackSpace(DeleteBack)로 윗줄('5. 세부 추진 내용')에 붙여 빈 줄을 완전히 제거!
    if (-not $isTreatAsChar) {
        try { $hwp.Run("DeleteBack") | Out-Null } catch {}
    }
    try { $hwp.Run("MoveLineEnd") | Out-Null } catch {}
    return @{ ok = $true; treatAsChar = $isTreatAsChar }
}

# 4단계: 한컴 HwpCtrl ActiveX 누름틀(결재제목 / 본문) 직접 입력
$insertedTable = $false
$tblTreatAsChar = $null
if ($null -ne $hwpCtrl) {
    Start-Sleep -Milliseconds 120
    if ($docTitle) {
        try {
            $hwpCtrl.PutFieldText("결재제목", $docTitle) | Out-Null
            $filledTitle = $true
        } catch {}
    }

    # 구조화 블록(텍스트 + 네이티브 HWP 표)이 전달된 경우 (예: 계획서 세부 추진 내용 표)
    $hasBlocks = ($null -ne $bodyBlocks -and $bodyBlocks.Count -gt 0)
    if ($hasBlocks) {
        try {
            $existingBody = ""
            try { $existingBody = [string]$hwpCtrl.GetFieldText("본문") } catch {}
            if ($existingBody -and $existingBody.Trim().Length -gt 0) {
                try { $hwpCtrl.PutFieldText("본문", "") | Out-Null } catch {}
            }
            $moved = $hwpCtrl.MoveToField("본문", $true, $true, $false)
            if ($moved) {
                for ($bi = 0; $bi -lt $bodyBlocks.Count; $bi++) {
                    $blk = $bodyBlocks[$bi]
                    $bType = if ($null -ne $blk.type) { [string]$blk.type } else { "text" }
                    if ($bType -eq "table") {
                        $tRes = Invoke-HwpInsertTable $hwpCtrl $blk
                        if ($tRes -is [hashtable] -and $tRes.ok) {
                            $insertedTable = $true
                            $tblTreatAsChar = $tRes.treatAsChar
                        } elseif ($tRes -eq $true) {
                            $insertedTable = $true
                        }
                    } else {
                        $bTxt = if ($null -ne $blk.text) { [string]$blk.text } else { "" }
                        if ($bTxt) { Invoke-HwpInsertText $hwpCtrl $bTxt }
                    }
                    if ($bi -lt ($bodyBlocks.Count - 1)) {
                        $hwpCtrl.Run("BreakPara") | Out-Null
                    }
                }
                $filledBody = $true
            }
        } catch {}
    }

    if (-not $filledBody -and $bodyText) {
        try {
            $crlfBody = ($bodyText -replace "`r`n", "`n") -replace "`n", "`r`n"
            $hwpCtrl.PutFieldText("본문", $crlfBody) | Out-Null
            $readBack = ""
            try { $readBack = [string]$hwpCtrl.GetFieldText("본문") } catch {}
            $firstWord = $bodyText.Trim()
            if ($firstWord.Length -gt 6) { $firstWord = $firstWord.Substring(0, 6) }
            if ($readBack -and $firstWord -and $readBack.Contains($firstWord)) {
                $filledBody = $true
            } else {
                # 보조: MoveToField('본문') + InsertText 액션
                $moved = $hwpCtrl.MoveToField("본문", $true, $true, $false)
                if ($moved) {
                    Invoke-HwpInsertText $hwpCtrl $bodyText
                    $filledBody = $true
                }
            }
        } catch {}
    }
}

try { [WxsComHelper]::SetForegroundWindow([IntPtr]$targetWin.Hwnd) | Out-Null } catch {}

$res = @{
    ok = ($filledTitle -or $filledBody)
    filledTitle = $filledTitle
    filledBody = $filledBody
    insertedTable = $insertedTable
    tblTreatAsChar = $tblTreatAsChar
    windowTitle = $targetWin.Title
    waitedMs = $sw.ElapsedMilliseconds
    hwpReady = ($null -ne $hwpCtrl)
}
Write-Output ($res | ConvertTo-Json -Compress)
