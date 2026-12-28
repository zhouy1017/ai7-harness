# 在测试机上用程序开、改、存。只在测试机上跑：它会启动 Word 或 WPS。
#
#   powershell -ExecutionPolicy Bypass -File drive.ps1 -TestMachine -App word
#   powershell -ExecutionPolicy Bypass -File drive.ps1 -TestMachine -App wps
#   powershell -ExecutionPolicy Bypass -File drive.ps1 -TestMachine -App wps -File <补试文件> -To <新目录>
#
# 加 -Background：不露窗口。跑的时候有人打开了自己的文档，就把窗口露出来留给他，不退出。
#
# 光有 -TestMachine 不够：脚本所在目录里还要有标记文件 test-machine.txt，内容是这台机器的名字。
# 这个文件只在测试机上手工建，出稿工具不会生成它。
#
# 不带 -File：先把 drafts.tsv 里列的每一份只打开、不存、关掉，记下打不打得开；
# 再对 zini.docx、yangshu.docx 各做“只存”和“改一处再存”。结果都在 returned 里。
# 带 -File：把这一份只打开再存到 -To 里，原件不动。
# 写出来的话里不带路径和用户名。有一份没做成，退出码非 0。
#
# 参数自己读：交给 PowerShell 读的话，写错时它的报错带着脚本的完整路径。
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$App = $null
$Folder = $null
$File = $null
$To = $null
$TestMachine = $false
$Background = $false
$script:failed = 0

function Hide-Private([string]$text) {
    foreach ($one in @($File, $To, $Folder, $PSScriptRoot, $env:USERPROFILE, $env:USERNAME)) {
        if ($one) { $text = $text -ireplace [regex]::Escape($one), '…' }
    }
    # 盘符或网络路径起，一直抹到引号或行尾：路径里会有空格和括号。
    $text = $text -replace '(?<![A-Za-z])[A-Za-z]:[\\/][^"''<>|\r\n]*', '…'
    return $text -replace '\\\\[^"''<>|\r\n]+', '…'
}

# 上一次留下的同名文件挪到旁边的 previous 里：不会被当成这一次的结果，手工做的也没丢。
function Move-Aside([string]$path) {
    if (-not (Test-Path -LiteralPath $path)) { return }
    $old = Join-Path (Split-Path $path) 'previous'
    $null = New-Item -ItemType Directory -Force $old
    Move-Item -LiteralPath $path -Destination (Join-Path $old (Split-Path $path -Leaf)) -Force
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
    $office.Visible = -not $Background
    $office.DisplayAlerts = 0
    return $office
}

# 收尾。我们自己开的都已经关掉，这时还开着的是别人在这一个里打开的：留给他，不退出。
function Stop-Office($office) {
    if ($office.Documents.Count -gt 0) {
        $office.DisplayAlerts = -1
        $office.Visible = $true
        Write-Output "$App 里有别人打开的文档，没有退出，留着。"
        return
    }
    $office.Quit()
}

# 只打开、不存、关掉，记一行“文件、打得开还是打不开、原话”。打开的是拷贝，原件不动。
function Test-Open($office, [string]$source, [string]$log) {
    $name = Split-Path $source -Leaf
    $work = Join-Path (Split-Path $log) ('tmp-open-' + $name)
    $doc = $null
    $said = ''
    try {
        Copy-Item -LiteralPath $source -Destination $work -Force
        $doc = $office.Documents.Open($work, $false, $true, $false)
        $verdict = '打得开'
    } catch {
        $verdict = '打不开'
        $said = (Hide-Private $_.Exception.GetBaseException().Message) -replace '[\t\r\n]+', ' '
        $script:failed++
    } finally {
        if ($null -ne $doc) { try { $doc.Close($false) } catch { } }
        if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Force -ErrorAction SilentlyContinue }
    }
    [IO.File]::AppendAllText($log, "$name`t$verdict`t$said`n")
    Write-Host "${name}：$verdict $said"
    return $verdict -eq '打得开'
}

# 在一份拷贝上做，做成了才改成正式的名字：半路出错不能留下一份看着像返回的原样拷贝。
function Invoke-Round($office, [string]$source, [string]$target, [bool]$edit) {
    $name = Split-Path $target -Leaf
    $work = Join-Path (Split-Path $target) ('tmp-' + $name)
    $doc = $null
    try {
        Copy-Item -LiteralPath $source -Destination $work -Force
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
                $script:failed++
                Write-Output "${name}：回复程序加不了，要人点（见 steps.md）"
            }
        }
        $doc.Saved = $false
        $doc.Save()
        $doc.Close($false)
        $doc = $null
        $after = [Convert]::ToBase64String([IO.File]::ReadAllBytes($work))
        if ($after -ceq [Convert]::ToBase64String([IO.File]::ReadAllBytes($source))) {
            throw '没有真的存盘'
        }
        Move-Item -LiteralPath $work -Destination $target -Force
        Write-Output "${name}：已存"
    } catch {
        $script:failed++
        Write-Output ("${name}：没做成（" + (Hide-Private $_.Exception.GetBaseException().Message) + '）。请手工打开看有没有修复提示。')
    } finally {
        if ($null -ne $doc) { try { $doc.Close($false) } catch { } }
        if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Force -ErrorAction SilentlyContinue }
    }
}

try {
    for ($i = 0; $i -lt $args.Count; $i++) {
        $key = "$($args[$i])"
        if ($key -ieq '-TestMachine') { $TestMachine = $true; continue }
        if ($key -ieq '-Background') { $Background = $true; continue }
        if (@('-App', '-Folder', '-File', '-To') -notcontains $key) { throw '认不出的参数。用法见 steps.md。' }
        $i++
        if ($i -ge $args.Count) { throw "$key 后面少了值。" }
        Set-Variable -Name $key.Substring(1) -Value "$($args[$i])"
    }
    if (-not $TestMachine) { throw '这个脚本只在测试机上跑，确认在测试机上再加 -TestMachine。' }
    # 第二道：标记文件。开关谁都加得上，标记要有人在这台机器上亲手建。
    $marker = Join-Path $PSScriptRoot 'test-machine.txt'
    $owner = ''
    if (Test-Path -LiteralPath $marker -PathType Leaf) { $owner = [IO.File]::ReadAllText($marker).Trim() }
    if ($owner -ine [Environment]::MachineName) {
        throw ('没有启动 Word 或 WPS：脚本所在目录里没有写着这台机器名字的标记文件 test-machine.txt。' +
            '只有确认这台是测试机，才在脚本所在目录里手工执行：Set-Content -Encoding utf8 test-machine.txt $env:COMPUTERNAME')
    }
    if ($App -ine 'word' -and $App -ine 'wps') { throw '要给 -App word 或 -App wps。' }
    $App = $App.ToLowerInvariant()
    if ([bool]$File -ne [bool]$To) { throw '-File 和 -To 要一起给。' }
    # 先把目录算好、出稿看到了、上一次的结果挪开，再叫起 Office。
    if ($File) {
        if (-not (Test-Path -LiteralPath $File -PathType Leaf)) { throw '-File 指的文件不在。' }
        $source = (Resolve-Path -LiteralPath $File).Path
        $null = New-Item -ItemType Directory -Force $To
        $target = Join-Path (Resolve-Path -LiteralPath $To).Path ($App + [IO.Path]::GetExtension($source))
        if ($target -ieq $source) { throw '-To 不能是原件所在的地方。' }
        Move-Aside $target
    } else {
        if (-not $Folder) { $Folder = $PSScriptRoot }
        $here = (Resolve-Path -LiteralPath $Folder).Path
        $list = Join-Path $here 'drafts.tsv'
        if (-not (Test-Path -LiteralPath $list)) { throw '这个目录里没有出稿清单 drafts.tsv。' }
        $drafts = @([IO.File]::ReadAllLines($list) | Where-Object { $_ } | ForEach-Object { $_.Split("`t")[0] })
        foreach ($one in $drafts) {
            if (-not (Test-Path -LiteralPath (Join-Path $here $one))) { throw "这个目录里没有出稿 $one。" }
        }
        $returned = Join-Path $here 'returned'
        $null = New-Item -ItemType Directory -Force $returned
        $log = Join-Path $returned "opens.$App.txt"
        Move-Aside $log
        foreach ($stem in @('zini', 'yangshu')) {
            foreach ($round in @('open', 'edit')) { Move-Aside (Join-Path $returned "$stem.$App.$round.docx") }
        }
    }
    $office = Start-Office
    try {
        $build = ''
        try { $build = "$($office.Build)" } catch { }
        Write-Output "$App 版本 $($office.Version) $build"
        if ($File) {
            Invoke-Round $office $source $target $false
        } else {
            $opened = @{}
            foreach ($one in $drafts) { $opened[$one] = Test-Open $office (Join-Path $here $one) $log }
            foreach ($stem in @('zini', 'yangshu')) {
                if (-not $opened["$stem.docx"]) {
                    Write-Output "$stem.docx 打不开，不做改和存。"
                    continue
                }
                $source = Join-Path $here "$stem.docx"
                Invoke-Round $office $source (Join-Path $returned "$stem.$App.open.docx") $false
                Invoke-Round $office $source (Join-Path $returned "$stem.$App.edit.docx") $true
            }
        }
    } finally {
        try { Stop-Office $office } catch { }
    }
} catch {
    Write-Output (Hide-Private $_.Exception.GetBaseException().Message)
    exit 1
}
if ($script:failed -gt 0) {
    Write-Output "有 $($script:failed) 处没做成，见上面。"
    exit 1
}
exit 0
