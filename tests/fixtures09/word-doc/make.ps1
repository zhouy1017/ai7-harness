# 生成本目录的旧版 .doc 样例：让本机的 Word 按自拟文字做一份，另存成 97-2003 格式。
# 用法：pwsh make.ps1（要装 Word；之后要更新 sources.json 和 README.md 里说的内容）。
# 做的时候署名临时设成“样例编辑”；清文档属性时 Word 把批注和修订的署名一律写成“作者”。
#在与个人无关的临时目录里存，存完搬过来。
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$work = Join-Path $env:PUBLIC 'ai7-word-sample'
New-Item -ItemType Directory -Force $work | Out-Null
$png = Join-Path $work 'pixel.png'
[IO.File]::WriteAllBytes($png, [Convert]::FromBase64String('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='))

$word = New-Object -ComObject Word.Application
$word.Visible = $false
$word.DisplayAlerts = 0
$name = $word.UserName
$initials = $word.UserInitials
try {
    $word.UserName = '样例编辑'
    $word.UserInitials = '样'
    $doc = $word.Documents.Add()

    function Add-Line([string]$text, [int]$style = -1) {
        $last = $doc.Paragraphs.Last.Range
        $last.InsertBefore($text)
        $last.Style = $style
        $last.InsertParagraphAfter()
        $doc.Paragraphs.Last.Range.Style = -1
        $doc.Paragraphs.Item($doc.Paragraphs.Count - 1).Range
    }
    function Find-In($range, $text) {
        $found = $range.Duplicate
        if (-not $found.Find.Execute($text)) { throw "找不到 $text" }
        $found
    }

    Add-Line '旧样例书' -63 | Out-Null                       # Title
    Add-Line '第一章　渡口' -2 | Out-Null                    # Heading 1
    $note = Add-Line '灯塔建于光绪年间，后来重修过两次。'
    $spot = Find-In $note '年间'
    $spot.Collapse(0)
    $doc.Footnotes.Add($spot, [Type]::Missing, '据自拟的县志。') | Out-Null
    $spot = Find-In $doc.Paragraphs.Item(3).Range '两次'
    $spot.Collapse(0)
    $doc.Endnotes.Add($spot, [Type]::Missing, '两次重修都没有留下图纸。') | Out-Null
    $seen = Add-Line '他看了看怀表，差一刻六点。'
    $doc.Comments.Add((Find-In $seen '怀表'), '怀表还是手表？') | Out-Null
    Add-Line "甲𠮷丁👍戊，带缆$([char]11)换行之后$([char]9)制表之后。" | Out-Null
    $hidden = Add-Line '看得见藏起来看得见。'
    (Find-In $hidden '藏起来').Font.Hidden = -1
    # 拼音指南和带圈字符：Word 存成只有指令、没有显示结果的域。
    $ruby = Add-Line '泊船的印记。'
    (Find-In $ruby '泊').PhoneticGuide('bó')
    $spot = Find-In $doc.Paragraphs.Item($doc.Paragraphs.Count - 1).Range '印'
    $doc.Fields.Add($spot, -1, 'EQ \o\ac(○,印)', $false) | Out-Null
    Add-Line '第二章　起风' -2 | Out-Null
    $rich = Add-Line '粗体和链接都在这一段，本页第页。'
    (Find-In $rich '粗体').Font.Bold = -1
    $spot = Find-In $rich '第'
    $spot.Collapse(0)
    $doc.Fields.Add($spot, 33) | Out-Null                    # PAGE
    Add-Line '渔船' -50 | Out-Null                           # List Number
    Add-Line '货船' -50 | Out-Null
    Add-Line '图在这里：' | Out-Null
    $spot = $doc.Paragraphs.Item($doc.Paragraphs.Count - 1).Range.Duplicate
    $spot.MoveEnd(1, -1) | Out-Null
    $spot.Collapse(0)
    $doc.InlineShapes.AddPicture($png, $false, $true, $spot) | Out-Null

    $spot = $doc.Paragraphs.Last.Range
    $table = $doc.Tables.Add($spot, 3, 2)
    $table.Cell(1, 1).Range.Text = '船名'
    $table.Cell(1, 2).Range.Text = '归港'
    $table.Cell(2, 1).Range.Text = '顺风号'
    $table.Cell(2, 2).Range.Text = '六点'
    $table.Cell(3, 1).Range.Text = '合起来的一格'
    $table.Cell(3, 1).Merge($table.Cell(3, 2))

    # 第三章的章号是自动编号，文字里没有。
    $list = $doc.ListTemplates.Add($true)
    $level = $list.ListLevels.Item(1)
    $level.NumberFormat = '第%1章'
    $level.NumberStyle = 39                                  # 简体中文小写数字
    $level.StartAt = 3
    Add-Line '靠岸' -2 | Out-Null
    $doc.Paragraphs.Item($doc.Paragraphs.Count - 1).Range.ListFormat.ApplyListTemplate($list)
    $change = Add-Line '他点起一袋烟，等船回来。'
    Add-Line '最后一段。' | Out-Null

    $doc.TrackRevisions = $true
    (Find-In $change '一袋').Text = '一锅'
    $spot = Find-In $change '回来'
    $spot.Collapse(1)
    $spot.InsertBefore('都')
    $doc.TrackRevisions = $false

    $doc.RemoveDocumentInformation(8)                        # 文档属性
    $target = Join-Path $work 'sample.doc'
    $doc.SaveAs2($target, 0)                                 # wdFormatDocument
    $doc.Close(0)
    Copy-Item $target (Join-Path $here 'sample.doc') -Force
} finally {
    $word.UserName = $name
    $word.UserInitials = $initials
    $word.Quit(0)
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($word)
    Remove-Item $work -Recurse -Force
}
