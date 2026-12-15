# Guest-only fixed actions for package-preflight.mjs. No direct operator entry.
# #1851 must hold the exclusive, offline test-account session through cleanup.
# NSIS registers a per-user uninstall entry, a Start Menu shortcut and a
# separate updater cache. The short-lived bridge cannot own that cache across
# stages. Keep native installation blocked until the supervisor can do so.
# Quarantine on failure. Never repair, unregister, force quit or take over.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script:failure = 'lease'

function Assert-GuestCondition([bool] $Condition, [string] $Reason) {
    if (!$Condition) { $script:failure = $Reason; throw 'blocked' }
}

function Assert-GuestTime {
    $now = [DateTime]::UtcNow
    Assert-GuestCondition ($observed -le $now -and $now -lt $deadline -and ($deadline - $observed).TotalSeconds -le 300) 'freshness'
}

function Test-GuestRegistration([bool] $Expected) {
    # electron-builder UUID.v5(io.github.zhouy1017.ai7, ELECTRON_BUILDER_NS_UUID).
    $guid = 'f14e3cf5-69a6-5dcb-bb20-3db81ea00287'
    $uninstall = "Microsoft\Windows\CurrentVersion\Uninstall\$guid"
    foreach ($hive in 'HKLM:\Software', 'HKLM:\Software\WOW6432Node', 'HKCU:\Software\WOW6432Node', 'HKCU:\Software') {
        $app = Join-Path $hive $guid
        $record = Join-Path $hive $uninstall
        if ($Expected -and $hive -eq 'HKCU:\Software') {
            $location = Get-ItemPropertyValue -LiteralPath $app -Name InstallLocation
            $command = Get-ItemPropertyValue -LiteralPath $record -Name UninstallString
            $quiet = Get-ItemPropertyValue -LiteralPath $record -Name QuietUninstallString
            $shortcut = Get-ItemPropertyValue -LiteralPath $app -Name ShortcutName
            $version = Get-ItemPropertyValue -LiteralPath $record -Name DisplayVersion
            Assert-GuestCondition ($location -eq $installed -and $version -ceq $request.version -and
                $command -eq ('"' + $installed + '\Uninstall AI7.exe" /currentuser') -and
                $quiet -eq ($command + ' /S') -and $shortcut -ceq 'AI7' -and
                !((Get-Item -LiteralPath $app).GetValueNames() -contains 'MenuDirectory')) 'installation'
        } else {
            Assert-GuestCondition (!(Test-Path -LiteralPath $app) -and !(Test-Path -LiteralPath $record)) 'installation'
        }
    }
    foreach ($location in 'Programs', 'CommonPrograms', 'DesktopDirectory', 'CommonDesktopDirectory') {
        $folder = [Environment]::GetFolderPath($location)
        Assert-GuestCondition (![string]::IsNullOrEmpty($folder)) 'installation'
        $link = Join-Path $folder 'AI7.lnk'
        if ($Expected -and $location -eq 'Programs') {
            $item = Get-Item -LiteralPath $link
            Assert-GuestCondition (!$item.PSIsContainer -and !($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) 'installation'
            $target = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
            Assert-GuestCondition ($target.TargetPath -eq (Join-Path $installed 'AI7.exe') -and !$target.Arguments) 'installation'
            $script:registration = (Get-FileHash -Algorithm SHA256 -LiteralPath $link).Hash.ToLowerInvariant()
        } else {
            Assert-GuestCondition (!(Test-Path -LiteralPath $link)) 'installation'
        }
    }
    if (!$Expected) {
        foreach ($folder in $env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)}) {
            foreach ($name in 'AI7', 'ai7-harness', 'Programs\AI7', 'Programs\ai7-harness') {
                Assert-GuestCondition (!(Test-Path -LiteralPath (Join-Path $folder $name))) 'installation'
            }
        }
    }
}

function Assert-GuestSupervisor {
    Assert-GuestTime
    $prior = $script:failure
    $script:failure = 'lease'
    $runner = Get-Process -Id $lease.runnerPid
    $start = $runner.StartTime.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    Assert-GuestCondition ($start -ceq $lease.runnerStartedAt -and $runner.SessionId -eq $lease.sessionId -and
        $runner.ProcessName -in 'powershell','pwsh' -and !$runner.HasExited) 'lease'
    $script:failure = $prior
}

function Assert-GuestIdle {
    Assert-GuestSupervisor
    $names = @('AI7', 'Uninstall AI7', [IO.Path]::GetFileNameWithoutExtension($request.originals[0].name))
    $busy = @(Get-Process | Where-Object { $_.ProcessName -in $names })
    Assert-GuestCondition ($busy.Count -eq 0) 'ownership'
    Assert-GuestCondition (!(Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'ai7\startup-data-location.json')) -and
        !(Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'ai7\production\shell'))) 'location'
    if ($installer) {
        $script:failure = 'installation'
        Test-GuestRegistration ($request.stage -ne 'prepare' -and $request.action -ne 'verify-uninstall')
    }
    Assert-GuestTime
}

function New-GuestStartInfo([string] $File) {
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $File
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.WorkingDirectory = [IO.Path]::GetDirectoryName($File)
    $info.EnvironmentVariables.Clear()
    foreach ($key in 'SystemRoot','WINDIR','PATHEXT','ComSpec','USERPROFILE') {
        $info.EnvironmentVariables[$key] = [Environment]::GetEnvironmentVariable($key)
    }
    $info.EnvironmentVariables['PATH'] = 'C:\Windows\System32;C:\Windows'
    foreach ($key in 'TEMP','TMP','APPDATA','LOCALAPPDATA') {
        $info.EnvironmentVariables[$key] = Join-Path $profileFolder $key
    }
    return $info
}

function Invoke-GuestInstall {
    $script:failure = 'installation'
    Assert-GuestCondition ($installer -and $request.stage -eq 'prepare' -and !(Test-Path -LiteralPath $installed)) 'installation'
    $setup = Join-Path $root ('originals\AI7-' + $request.version + '-win-x64-setup.exe')
    $info = New-GuestStartInfo $setup
    $info.Arguments = '/S /currentuser /D=' + $installed
    # Only new private temp directories. Removal below is non-recursive and
    # deliberately fails if the installer has left anything in them.
    foreach ($key in 'TEMP','TMP','APPDATA','LOCALAPPDATA') {
        $null = New-Item -ItemType Directory -Path $info.EnvironmentVariables[$key]
    }
    Assert-GuestIdle
    $child = [Diagnostics.Process]::Start($info)
    Assert-GuestCondition ($child.WaitForExit(120000) -and $child.ExitCode -eq 0) 'installation'
    Test-GuestRegistration $true
    foreach ($key in 'TEMP','TMP','APPDATA','LOCALAPPDATA') {
        [IO.Directory]::Delete($info.EnvironmentVariables[$key], $false)
    }
    return @{ exit = $child.ExitCode; registered = $true; owned = $true; registrationSha256 = $script:registration }
}

function Assert-OwnedProcess([Diagnostics.Process] $Process) {
    Assert-GuestSupervisor
    Assert-GuestCondition (!$Process.HasExited -and $Process.SessionId -eq $lease.sessionId -and
        $Process.Path -eq $entry -and [GuestWindow]::Owned($jobHandle, $Process.Handle)) 'window'
}

function Wait-GuestElement([scriptblock] $Find, [string] $Reason) {
    $script:failure = $Reason
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        Assert-GuestTime
        $matchesFound = @(& $Find)
        Assert-GuestCondition ($matchesFound.Count -le 1) $Reason
        if ($matchesFound.Count -eq 1) { return $matchesFound[0] }
        Start-Sleep -Milliseconds 200
    } while ($timer.Elapsed.TotalSeconds -lt 30)
    Assert-GuestCondition $false $Reason
}

function Get-OwnedWindow([Diagnostics.Process] $Process, [string] $Title) {
    Assert-OwnedProcess $Process
    $condition = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$Process.Id)
    foreach ($element in [Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children, $condition)) {
        $current = $element.Current
        if (!$current.IsOffscreen -and $current.IsEnabled -and (!$Title -or $current.Name -ceq $Title)) {
            Assert-GuestCondition ([GuestWindow]::WindowOwner($current.NativeWindowHandle) -eq $Process.Id) 'window'
            $element
        }
    }
}

function Find-GuestControl($Window, $Property, $Value, $Type) {
    $condition = [Windows.Automation.PropertyCondition]::new($Property, $Value)
    foreach ($element in $Window.FindAll([Windows.Automation.TreeScope]::Descendants, $condition)) {
        if ($element.Current.IsEnabled -and (!$Type -or $element.Current.ControlType -eq $Type)) { $element }
    }
}

function Invoke-OwnedControl($Window, $Control, [string] $Folder = '') {
    # No global keystrokes, coordinates or foreground-window guesses. Recheck
    # the exact top-level handle and child ownership at each invocation.
    Assert-OwnedProcess $owner
    Assert-GuestCondition ([GuestWindow]::WindowOwner($Window.Current.NativeWindowHandle) -eq $owner.Id -and
        $Control.Current.ProcessId -eq $owner.Id -and !$Control.Current.IsOffscreen) 'window'
    if ($Folder) {
        $value = $Control.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
        $value.SetValue($Folder)
        Assert-GuestCondition ($value.Current.Value -eq $Folder) 'location'
    } else {
        $Control.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    }
}

function Assert-NoUnsavedWork($Window) {
    $labels = $Window.FindAll([Windows.Automation.TreeScope]::Descendants,
        [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,
            [Windows.Automation.ControlType]::Text))
    foreach ($label in $labels) {
        if (!$label.Current.IsOffscreen -and $label.Current.Name -match '未保存|还没有保存|窗口未关闭|unsaved') {
            Assert-GuestCondition $false 'unsaved'
        }
    }
}

function Close-OwnedWindow($Window) {
    $script:failure = 'close'
    Assert-OwnedProcess $owner
    $handle = $Window.Current.NativeWindowHandle
    Assert-GuestCondition ($handle -ne 0 -and [GuestWindow]::WindowOwner($handle) -eq $owner.Id -and
        $Window.Current.ProcessId -eq $owner.Id) 'window'
    Assert-NoUnsavedWork $Window
    $pattern = $Window.GetCurrentPattern([Windows.Automation.WindowPattern]::Pattern)
    $owner.Refresh()
    $windows = @(Get-OwnedWindow $owner '')
    Assert-GuestCondition ($windows.Count -eq 1 -and $windows[0].Current.NativeWindowHandle -eq $handle -and
        $owner.MainWindowHandle -eq [IntPtr]$handle -and !$pattern.Current.IsModal) 'close'
    Assert-OwnedProcess $owner
    Assert-GuestCondition ([GuestWindow]::WindowOwner($handle) -eq $owner.Id) 'window'
    # One normal close request to this UIA window only. Never answer a prompt,
    # discard a document, send global keys or escalate after a timeout.
    $pattern.Close()
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (!$owner.WaitForExit(200)) {
        Assert-OwnedProcess $owner
        Assert-GuestCondition ($timer.Elapsed.TotalSeconds -lt 30) 'close'
        if ([GuestWindow]::WindowOwner($handle) -eq $owner.Id) { Assert-NoUnsavedWork $Window }
    }
    Assert-GuestCondition ($owner.ExitCode -eq 0) 'close'
    while ([GuestWindow]::Remaining($jobHandle) -ne 0) {
        Assert-GuestSupervisor
        Assert-GuestCondition ($timer.Elapsed.TotalSeconds -lt 30) 'close'
        Start-Sleep -Milliseconds 100
    }
    Assert-GuestIdle
}

# Only native controls belonging to this process and this owned window.
# Picker titles and confirmation labels come from the packaged Chinese UI.
function Wait-ReviewControl([string] $Label, $Kind) {
    return Wait-GuestElement {
        Find-GuestControl $window $name $Label $Kind | Where-Object { !$_.Current.IsOffscreen }
    } 'review'
}

function Invoke-ReviewPicker([string] $Title, [string] $Path) {
    $picker = Wait-GuestElement { Get-OwnedWindow $owner $Title |
        Where-Object { $_.Current.ClassName -eq '#32770' } } 'review'
    $edit = Wait-GuestElement {
        Find-GuestControl $picker $type ([Windows.Automation.ControlType]::Edit) $null |
            Where-Object { $_.Current.AutomationId -in '1148','1152','1001' -and !$_.Current.IsOffscreen }
    } 'review'
    Invoke-OwnedControl $picker $edit $Path
    $confirm = Wait-GuestElement {
        Find-GuestControl $picker ([Windows.Automation.AutomationElement]::AutomationIdProperty) '1' $button
    } 'review'
    Invoke-OwnedControl $picker $confirm
}

function Invoke-LocalReviewExport {
    $script:failure = 'review'
    $source = Join-Path $base 'input\sample1.docx'
    $destination = Join-Path $base 'outward\review.docx'
    Assert-GuestCondition ((Get-FileHash -Algorithm SHA256 -LiteralPath $source).Hash -eq $request.sampleSha256 -and
        !(Test-Path -LiteralPath $destination)) 'review'
    $link = [Windows.Automation.ControlType]::Hyperlink
    $text = [Windows.Automation.ControlType]::Text
    $steps = [Collections.Generic.List[string]]::new()
    Invoke-OwnedControl $window (Wait-ReviewControl '书库' $link)
    Invoke-OwnedControl $window (Wait-ReviewControl '导入稿件' $button)
    Invoke-ReviewPicker '选择要导入的稿件文件' $source
    # Only a new Book. Never attach to, replace or re-import into an old one.
    $title = Wait-GuestElement { Find-GuestControl $window ([Windows.Automation.AutomationElement]::AutomationIdProperty) 'book-title' ([Windows.Automation.ControlType]::Edit) } 'review'
    Assert-GuestCondition ($title.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value -ceq 'sample1') 'review'
    Invoke-OwnedControl $window (Wait-ReviewControl '导入' $button)
    $bookWindow = Wait-GuestElement {
        Get-OwnedWindow $owner '' | Where-Object {
            $_.Current.ClassName -eq 'Chrome_WidgetWin_1' -and @(Find-GuestControl $_ $name '审阅' $link).Count -eq 1
        }
    } 'review'
    $window = $bookWindow
    $steps.Add('imported')
    Invoke-OwnedControl $window (Wait-ReviewControl '审阅' $link)
    Invoke-OwnedControl $window (Wait-ReviewControl '本地文字检查' $button)
    $whole = Wait-ReviewControl '全书' ([Windows.Automation.ControlType]::RadioButton)
    Assert-GuestCondition ($whole.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected) 'review'
    $steps.Add('whole-book')
    $localOnly = '本次只做本地文字检查；关闭后恢复已选的审阅类别。'
    $null = Wait-ReviewControl $localOnly $text
    $steps.Add('local-only')
    Invoke-OwnedControl $window (Wait-ReviewControl '先看计划' $button)
    $null = Wait-ReviewControl '只在本机读取，不发送任何内容。' $text
    # Opening the disclosure alone does not prove previewTaskLaunch returned.
    $null = Wait-ReviewControl '已显示审阅估计。' $text
    $steps.Add('prepared')
    $start = Wait-ReviewControl '开始审阅' $button
    $null = Wait-ReviewControl $localOnly $text
    Assert-GuestCondition ($whole.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected) 'review'
    Invoke-OwnedControl $window $start
    $steps.Add('confirmed')
    $finding = Wait-GuestElement {
        Find-GuestControl $window $name '回到原文' $button | Where-Object { !$_.Current.IsOffscreen } | Select-Object -First 1
    } 'review'
    $steps.Add('settled')
    Invoke-OwnedControl $window $finding
    $menu = Wait-ReviewControl '导出 ▾' $button
    $steps.Add('located')
    Invoke-OwnedControl $window $menu
    $export = Wait-ReviewControl '导出 稿件 · DOCX' $button
    Assert-GuestCondition (!(Test-Path -LiteralPath $destination)) 'export'
    Invoke-OwnedControl $window $export
    Invoke-ReviewPicker '选择导出位置' $destination
    $null = Wait-ReviewControl '已导出到所选位置' $text
    Assert-GuestCondition (Test-Path -LiteralPath $destination -PathType Leaf) 'export'
    $steps.Add('exported')
    return @{ steps = $steps.ToArray(); handle = $window.Current.NativeWindowHandle }
}

function Invoke-GuestWindow {
    $script:failure = 'window'
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    # A private job tracks the relaunch helper and its descendants. It has
    # no kill-on-close flag. The runner retains the outer isolation boundary.
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class GuestWindow {
    [DllImport("kernel32.dll")] public static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll")] public static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
    [StructLayout(LayoutKind.Sequential)]
    struct Accounting {
        public long User, Kernel, PeriodUser, PeriodKernel;
        public uint Faults, Total, Active, Terminated;
    }
    [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting info, int size, IntPtr length);
    public static uint Remaining(IntPtr job) {
        Accounting info;
        if (!QueryInformationJobObject(job, 1, out info, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero))
            throw new InvalidOperationException();
        return info.Active;
    }
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    public static bool Owned(IntPtr job, IntPtr process) {
        bool result;
        return IsProcessInJob(process, job, out result) && result;
    }
    public static int WindowOwner(int window) {
        uint pid;
        return GetWindowThreadProcessId(new IntPtr(window), out pid) == 0 ? 0 : (int)pid;
    }
}
'@
    $first = $request.stage -ceq 'first-start'
    $moved = $request.stage -ceq 'move'
    $portable = if ($moved) { Join-Path $base 'moved\AI7' } else { Join-Path $base 'AI7' }
    $entry = if ($installer) { Join-Path $installed 'AI7.exe' } else { Join-Path $portable 'app\AI7.exe' }
    $data = if ($installer) { Join-Path $base 'data' } else { Join-Path $portable 'data' }
    $info = New-GuestStartInfo $entry
    foreach ($key in 'TEMP','TMP','APPDATA','LOCALAPPDATA') {
        $path = $info.EnvironmentVariables[$key]
        if ($first) { $null = New-Item -ItemType Directory -Path $path }
        $dir = Get-Item -LiteralPath $path
        Assert-GuestCondition ($dir.PSIsContainer -and !($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) 'location'
    }
    $local = Join-Path $info.EnvironmentVariables['LOCALAPPDATA'] 'ai7'
    $choice = Join-Path $local 'startup-data-location.json'
    $name = [Windows.Automation.AutomationElement]::NameProperty
    $type = [Windows.Automation.AutomationElement]::ControlTypeProperty
    $button = [Windows.Automation.ControlType]::Button
    $jobHandle = [GuestWindow]::CreateJobObject([IntPtr]::Zero, $null)
    Assert-GuestCondition ($jobHandle -ne [IntPtr]::Zero) 'window'
    $script:failure = 'staged'
    Assert-GuestCondition ((Get-FileHash -Algorithm SHA256 -LiteralPath $entry).Hash -eq $request.entrySha256) 'staged'
    Assert-GuestIdle
    $script:failure = 'window'
    $owner = [Diagnostics.Process]::Start($info)
    Assert-GuestCondition ([GuestWindow]::AssignProcessToJobObject($jobHandle, $owner.Handle)) 'window'
    $initial = $owner.Id
    $chooserExit = $null
    if ($installer -and $first) {
        $chooser = Wait-GuestElement { Get-OwnedWindow $owner '选择数据位置' } 'location'
        $choose = Wait-GuestElement { Find-GuestControl $chooser $name '选择文件夹…' $button } 'location'
        Invoke-OwnedControl $chooser $choose
        $picker = Wait-GuestElement { Get-OwnedWindow $owner '选择产品数据位置' |
            Where-Object { $_.Current.ClassName -eq '#32770' } } 'location'
        $edit = Wait-GuestElement { Find-GuestControl $picker $type ([Windows.Automation.ControlType]::Edit) $null |
            Where-Object { $_.Current.AutomationId -in '1148','1152','1001' } } 'location'
        Invoke-OwnedControl $picker $edit $data
        $confirm = Wait-GuestElement { Find-GuestControl $picker ([Windows.Automation.AutomationElement]::AutomationIdProperty) '1' $button } 'location'
        Invoke-OwnedControl $picker $confirm
        Assert-GuestCondition ($owner.WaitForExit(30000) -and $owner.ExitCode -eq 0) 'restart'
        $chooserExit = $owner.ExitCode
        $script:failure = 'location'
        $stored = Get-Item -LiteralPath $choice
        Assert-GuestCondition (!($stored.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $stored.Length -lt 4096) 'location'
        $location = [IO.File]::ReadAllText($choice) | ConvertFrom-Json
        Assert-GuestCondition ($location.version -eq 1 -and $location.dataRoot -eq $data) 'location'
        $owner = Wait-GuestElement {
            foreach ($candidate in (Get-Process -Name AI7 -ErrorAction SilentlyContinue)) {
                if ($candidate.Id -ne $initial -and $candidate.MainWindowHandle -ne [IntPtr]::Zero -and
                    [GuestWindow]::Owned($jobHandle, $candidate.Handle)) { $candidate }
            }
        } 'restart'
    }
    $window = Wait-GuestElement { Get-OwnedWindow $owner '' |
        Where-Object { $_.Current.ClassName -eq 'Chrome_WidgetWin_1' } } 'window'
    $settings = Wait-GuestElement { Find-GuestControl $window $name '设置' ([Windows.Automation.ControlType]::Hyperlink) } 'interaction'
    Invoke-OwnedControl $window $settings
    $storage = Wait-GuestElement { Find-GuestControl $window $name '数据与存储' $button } 'interaction'
    Invoke-OwnedControl $window $storage
    $null = Wait-GuestElement { Find-GuestControl $window $name '产品数据位置' ([Windows.Automation.ControlType]::Text) } 'interaction'
    $shown = Wait-GuestElement { Find-GuestControl $window $name $data ([Windows.Automation.ControlType]::Text) } 'location'
    Assert-OwnedProcess $owner
    Assert-GuestCondition ($shown.Current.ProcessId -eq $owner.Id -and !$shown.Current.IsOffscreen) 'window'
    if (!$installer) {
        Assert-GuestCondition (!(Test-Path -LiteralPath $choice) -and !(Test-Path -LiteralPath (Join-Path $local 'production'))) 'location'
    }
    $result = @{ owned = $true; interactive = $true; sessionId = $owner.SessionId; initialPid = $initial; pid = $owner.Id
        windowPid = [GuestWindow]::WindowOwner($window.Current.NativeWindowHandle); chooserExit = $chooserExit
        selected = ($installer -and $first); stored = $installer; dataMatches = ($shown.Current.Name -eq $data); fallback = $false; moved = $moved }
    if ($request.action -ceq 'review-export') {
        $review = Invoke-LocalReviewExport
        $window = Wait-GuestElement { Get-OwnedWindow $owner '' |
            Where-Object { $_.Current.NativeWindowHandle -eq $review.handle } } 'window'
        $result.steps = $review.steps
        $result.sampleSha256 = $request.sampleSha256
    }
    Close-OwnedWindow $window
    $result.closed = $true
    $result.unsaved = $false
    $result.exit = $owner.ExitCode
    $result.remaining = [GuestWindow]::Remaining($jobHandle)
    return $result
}

function Invoke-GuestAction {
    Assert-GuestTime
    $node = Get-CimInstance Win32_Process -Filter "ProcessId=$PID" -Property ParentProcessId
    $caller = Get-CimInstance Win32_Process -Filter ("ProcessId=" + [int]$node.ParentProcessId) -Property ParentProcessId,Name,SessionId
    Assert-GuestCondition ($request.nodePid -eq $node.ParentProcessId -and $caller.Name -eq 'node.exe' -and
        $caller.ParentProcessId -eq $lease.runnerPid -and $caller.SessionId -eq $lease.sessionId -and
        $lease.sessionId -gt 0 -and $lease.guestId -eq [Environment]::MachineName -and
        $lease.guestId -cmatch '^ai7-testbed-0[123]$' -and $lease.cellId -cin 'installer-empty','portable-empty','installer-0.7.9','portable-0.7.9' -and
        $lease.exclusive -and $lease.background -and $lease.testAccount -and $lease.offline -and
        $request.version -cmatch '^\d+\.\d+\.\d+(-rc\.\d+)?$' -and $root -match '^[A-Z]:\\(?:[^:]+\\)?ai7-l4-[a-z0-9_-]+$') 'lease'
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    Assert-GuestCondition (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) 'lease'
    if ($installer) {
        Assert-GuestCondition ($lease.installation.clean -and $lease.installation.uninstallGuard) 'lease'
        # electron-builder 26.15.3 include/installer.nsh copies installer.exe
        # to the LocalAppData Known Folder's ai7-harness-updater directory.
        # Its uninstaller leaves that copy. Environment strings and a boolean
        # cannot prove prior absence, exclusive ownership or atomic retention.
        # No native install/uninstall until a persistent supervisor holds it.
        Assert-GuestCondition $false 'installer-cache'
    }
    # No native interruption/restore or previous-version driver has been
    # authorized. In particular do not fake this with a kill or a DB rewrite.
    if ($request.stage -cin 'recover','rollback') { Assert-GuestCondition $false 'recovery-unavailable' }
    Assert-GuestIdle
    if ($request.action -eq 'probe') {
        return @{ guestId = $lease.guestId; sessionId = $lease.sessionId; runnerPid = $lease.runnerPid
            runnerStartedAt = $lease.runnerStartedAt; activeProcesses = @(); redirected = $false
            installed = ($installer -and $request.stage -ne 'prepare') }
    }
    $script:failure = 'staged'
    foreach ($file in $request.originals) {
        Assert-GuestCondition ($file.name -cin @("AI7-$($request.version)-win-x64-setup.exe", "AI7-$($request.version)-win-x64-portable.zip")) 'staged'
        $hash = Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $root ('originals\' + $file.name))
        Assert-GuestCondition ($hash.Hash -eq $file.sha256) 'staged'
    }
    if ($request.action -ceq 'install') { return Invoke-GuestInstall }
    if ($request.action -ceq 'move') {
        $script:failure = 'move'
        Assert-GuestCondition (!$installer -and $request.stage -ceq 'move') 'move'
        $source = Join-Path $base 'AI7'
        $parent = Join-Path $base 'moved'
        foreach ($path in $root, $base, $source) {
            $dir = Get-Item -LiteralPath $path
            Assert-GuestCondition ($dir.PSIsContainer -and $dir.FullName -eq $path -and
                !($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) 'move'
        }
        Assert-GuestCondition (!(Test-Path -LiteralPath $parent)) 'move'
        Assert-GuestIdle
        $created = New-Item -ItemType Directory -Path $parent
        Assert-GuestCondition ($created.FullName -eq $parent -and !($created.Attributes -band [IO.FileAttributes]::ReparsePoint)) 'move'
        Assert-GuestSupervisor
        [IO.Directory]::Move($source, (Join-Path $parent 'AI7'))
        return @{ moved = $true }
    }
    Assert-GuestCondition (($request.action -ceq 'first-start' -and $request.stage -ceq 'first-start') -or
        ($request.action -ceq 'review-export' -and $request.stage -ceq 'review-export') -or
        ($request.action -ceq 'reopen' -and $request.stage -cin 'reopen','move')) 'lease'
    return Invoke-GuestWindow
}

try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $lease = $request.lease
    if ($lease.runnerStartedAt -is [datetime]) {
        $lease.runnerStartedAt = $lease.runnerStartedAt.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    }
    $observed = ([DateTimeOffset]$request.observedAt).UtcDateTime
    $deadline = ([DateTimeOffset]$request.validUntil).UtcDateTime
    $root = (Get-Location).Path
    $installer = $lease.cellId -cin 'installer-empty','installer-0.7.9'
    $base = Join-Path $root $lease.cellId
    $profileFolder = Join-Path $base 'profile'
    $installed = Join-Path $base 'installed'
    $result = Invoke-GuestAction
    Assert-GuestTime
    [Console]::Out.WriteLine(($result | ConvertTo-Json -Compress))
    exit 0
} catch {
    [Console]::Out.WriteLine($script:failure)
    exit 1
}
