# 在测试机上用程序开、改、存。只在测试机上跑：它会启动 Word 或 WPS。
#
#   powershell -ExecutionPolicy Bypass -File drive.ps1 -TestMachine -App word
#   powershell -ExecutionPolicy Bypass -File drive.ps1 -TestMachine -App wps
#   powershell -ExecutionPolicy Bypass -File drive.ps1 -TestMachine -App wps -File <补试文件> -To <新目录>
#
# 不带 -File：对本目录的 zini.docx、yangshu.docx 各做“只存”和“改一处再存”，结果在 returned 里。
# 带 -File：把这一份只打开再存到 -To 里，原件不动。
# 写出来的话里不带路径和用户名。
param(
    [Parameter(Mandatory = $true)][ValidateSet('word', 'wps')][string]$App,
    [string]$Folder,
    [string]$File,
    [string]$To,
    [switch]$TestMachine
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Hide-Private([string]$text) {
    foreach ($one in @($File, $To, $Folder, $env:USERPROFILE, $env:USERNAME)) {
        if ($one) { $text = $text -ireplace [regex]::Escape($one), '…' }
    }
    return $text -replace '[A-Za-z]:\\[^\s"'']*', '…'
}

function Start-Office {
    $ids = @('Word.Application')
    if ($App -eq 'wps') { $ids = @('KWPS.Application', 'WPS.Application') }
    $office = $null
    foreach ($id in $ids) {
        try { $office = New-Object -ComObject $id; break } catch { }
    }
    if ($null -eq $office) { throw "这台机器上用程序叫不起 $App，请照 steps.md 手工做。" }
    # 接到了已经开着文档的那一个上：不碰，也不退出它。
    if ($office.Documents.Count -gt 0) { throw "$App 里还开着别的文档。请自己存好关掉，再跑。" }
    # 装了 WPS 的机器上，Word.Application 这个名字可能被 WPS 占着。
    if ($App -eq 'word' -and "$($office.Path)" -match 'Kingsoft|WPS') {
        $office.Quit()
        throw 'Word.Application 叫起来的是 WPS。请照 steps.md 用 Word 手工做。'
    }
    $office.Visible = $true
    $office.DisplayAlerts = 0
    return $office
}

# 在一份拷贝上做，做成了才改成正式的名字：半路出错不能留下一份看着像返回的原样拷贝。
function Invoke-Round($office, [string]$source, [string]$target, [bool]$edit) {
    $name = Split-Path $target -Leaf
    $work = Join-Path (Split-Path $target) ('tmp-' + $name)
    Copy-Item -LiteralPath $source -Destination $work -Force
    $doc = $null
    try {
        $doc = $office.Documents.Open($work, $false, $false, $false)
        if ($edit) {
            $doc.TrackRevisions = $true
            $paragraph = $doc.Comments.Item(1).Scope.Paragraphs.Item(1).Range
            $end = $paragraph.End - 1
            $doc.Range($end, $end).InsertAfter('（试改）')
            try {
                $comment = $doc.Comments.Item(1)
                $null = $comment.Replies.Add($comment.Scope, '试回复')
                Write-Output "${name}：回复已由程序加上"
            } catch {
                Write-Output "${name}：回复程序加不了，要人点（见 steps.md）"
            }
        }
        $doc.Saved = $false
        $doc.Save()
        $doc.Close($false)
        $doc = $null
        if ((Get-FileHash -LiteralPath $work).Hash -eq (Get-FileHash -LiteralPath $source).Hash) {
            throw '没有真的存盘'
        }
        Move-Item -LiteralPath $work -Destination $target -Force
        Write-Output "${name}：已存"
    } catch {
        Write-Output ("${name}：没做成（" + (Hide-Private $_.Exception.Message) + '）。请手工打开看有没有修复提示。')
    } finally {
        if ($null -ne $doc) { try { $doc.Close($false) } catch { } }
        if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Force -ErrorAction SilentlyContinue }
    }
}

try {
    if (-not $TestMachine) { throw '这个脚本只在测试机上跑，确认在测试机上再加 -TestMachine。' }
    if ($File -and -not $To) { throw '带 -File 时要同时给 -To。' }
    # 先把目录算好、出稿看到了，再叫起 Office。
    if (-not $File) {
        # 不能写成参数的默认值：Windows 自带的 PowerShell 用 -File 跑时，那里的 $PSScriptRoot 是空的。
        if (-not $Folder) { $Folder = $PSScriptRoot }
        $here = (Resolve-Path -LiteralPath $Folder).Path
        foreach ($stem in @('zini', 'yangshu')) {
            if (-not (Test-Path -LiteralPath (Join-Path $here "$stem.docx"))) { throw "这个目录里没有出稿 $stem.docx。" }
        }
    }
    $office = Start-Office
    try {
        $build = ''
        try { $build = "$($office.Build)" } catch { }
        Write-Output "$App 版本 $($office.Version) $build"
        if ($File) {
            $source = (Resolve-Path -LiteralPath $File).Path
            $null = New-Item -ItemType Directory -Force $To
            $target = Join-Path (Resolve-Path -LiteralPath $To).Path ($App + [IO.Path]::GetExtension($source))
            if ($target -ieq $source) { throw '-To 不能是原件所在的地方。' }
            Invoke-Round $office $source $target $false
        } else {
            $returned = Join-Path $here 'returned'
            $null = New-Item -ItemType Directory -Force $returned
            foreach ($stem in @('zini', 'yangshu')) {
                $source = Join-Path $here "$stem.docx"
                Invoke-Round $office $source (Join-Path $returned "$stem.$App.open.docx") $false
                Invoke-Round $office $source (Join-Path $returned "$stem.$App.edit.docx") $true
            }
        }
    } finally {
        $office.Quit()
    }
} catch {
    Write-Output (Hide-Private $_.Exception.Message)
    exit 1
}
