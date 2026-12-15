# Guest-only fixed actions for package-preflight.mjs. No direct operator entry.
# #1851 must hold the exclusive, offline test-account session through cleanup.
# NSIS may register a per-user uninstall entry and a Start Menu shortcut. Before
# another run, the supervisor must verify removal of this installation and its
# registrations. Quarantine on failure. Never repair, unregister or kill here.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script:failure = 'lease'

function Assert-GuestCondition([bool] $Condition, [string] $Reason) {
    if (!$Condition) { $script:failure = $Reason; throw 'blocked' }
}

function Assert-GuestTime {
    Assert-GuestCondition ([DateTime]::UtcNow -lt $deadline) 'freshness'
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
            $version = Get-ItemPropertyValue -LiteralPath $record -Name DisplayVersion
            Assert-GuestCondition ($location -eq $installed -and $version -ceq $request.version -and
                $command -eq ('"' + $installed + '\Uninstall AI7.exe" /currentuser')) 'installation'
        } else {
            Assert-GuestCondition (!(Test-Path -LiteralPath $app) -and !(Test-Path -LiteralPath $record)) 'installation'
        }
    }
    if (!$Expected) {
        foreach ($location in 'Programs', 'CommonPrograms', 'DesktopDirectory', 'CommonDesktopDirectory') {
            $folder = [Environment]::GetFolderPath($location)
            Assert-GuestCondition ($folder -and !(Test-Path -LiteralPath (Join-Path $folder 'AI7.lnk'))) 'installation'
        }
        foreach ($folder in $env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)}) {
            foreach ($name in 'AI7', 'ai7-harness', 'Programs\AI7', 'Programs\ai7-harness') {
                Assert-GuestCondition (!(Test-Path -LiteralPath (Join-Path $folder $name))) 'installation'
            }
        }
    }
}

function Assert-GuestIdle {
    $runner = Get-Process -Id $lease.runnerPid
    $start = $runner.StartTime.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    Assert-GuestCondition ($start -ceq $lease.runnerStartedAt -and $runner.SessionId -eq $lease.sessionId -and
        $runner.ProcessName -in 'powershell','pwsh') 'lease'
    $names = @('AI7', 'Uninstall AI7', [IO.Path]::GetFileNameWithoutExtension($request.originals[0].name))
    $busy = @(Get-Process | Where-Object { $_.ProcessName -in $names })
    Assert-GuestCondition ($busy.Count -eq 0) 'ownership'
    Assert-GuestCondition (!(Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'ai7\startup-data-location.json')) -and
        !(Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'ai7\production\shell'))) 'location'
    if ($installer) {
        $script:failure = 'installation'
        Test-GuestRegistration ($request.stage -eq 'first-start')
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
    return @{ exit = $child.ExitCode; registered = $true; owned = $true }
}

function Assert-OwnedProcess([Diagnostics.Process] $Process) {
    Assert-GuestTime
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

function Invoke-GuestFirstStart {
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
    $entry = if ($installer) { Join-Path $installed 'AI7.exe' } else { Join-Path $base 'AI7\app\AI7.exe' }
    $data = if ($installer) { Join-Path $base 'data' } else { Join-Path $base 'AI7\data' }
    $info = New-GuestStartInfo $entry
    foreach ($key in 'TEMP','TMP','APPDATA','LOCALAPPDATA') {
        $null = New-Item -ItemType Directory -Path $info.EnvironmentVariables[$key]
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
    if ($installer) {
        $chooser = Wait-GuestElement { Get-OwnedWindow $owner '选择数据位置' } 'location'
        $choose = Wait-GuestElement { Find-GuestControl $chooser $name '选择文件夹…' $button } 'location'
        Invoke-OwnedControl $chooser $choose
        $picker = Wait-GuestElement { Get-OwnedWindow $owner '选择产品数据位置' } 'location'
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
    return @{ owned = $true; interactive = $true; sessionId = $owner.SessionId; initialPid = $initial; pid = $owner.Id
        windowPid = [GuestWindow]::WindowOwner($window.Current.NativeWindowHandle); chooserExit = $chooserExit
        selected = $installer; stored = $installer; dataMatches = ($shown.Current.Name -eq $data); fallback = $false }
}

function Invoke-GuestAction {
    Assert-GuestTime
    $node = Get-CimInstance Win32_Process -Filter "ProcessId=$PID" -Property ParentProcessId
    $caller = Get-CimInstance Win32_Process -Filter ("ProcessId=" + [int]$node.ParentProcessId) -Property ParentProcessId,Name,SessionId
    Assert-GuestCondition ($request.nodePid -eq $node.ParentProcessId -and $caller.Name -eq 'node.exe' -and
        $caller.ParentProcessId -eq $lease.runnerPid -and $caller.SessionId -eq $lease.sessionId -and
        $lease.sessionId -gt 0 -and $lease.guestId -eq [Environment]::MachineName -and
        $lease.guestId -cmatch '^ai7-testbed-0[123]$' -and $lease.cellId -cin 'installer-empty','portable-empty' -and
        $lease.exclusive -and $lease.background -and $lease.testAccount -and $lease.offline -and
        $request.version -cmatch '^\d+\.\d+\.\d+(-rc\.\d+)?$' -and $root -match '^[A-Z]:\\(?:[^:]+\\)?ai7-l4-[a-z0-9_-]+$') 'lease'
    $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    Assert-GuestCondition (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) 'lease'
    if ($installer) { Assert-GuestCondition ($lease.installation.clean -and $lease.installation.uninstallGuard) 'lease' }
    Assert-GuestIdle
    if ($request.action -eq 'probe') {
        return @{ guestId = $lease.guestId; sessionId = $lease.sessionId; runnerPid = $lease.runnerPid
            runnerStartedAt = $lease.runnerStartedAt; activeProcesses = @(); redirected = $false
            installed = ($installer -and $request.stage -eq 'first-start') }
    }
    $script:failure = 'staged'
    foreach ($file in $request.originals) {
        Assert-GuestCondition ($file.name -cin @("AI7-$($request.version)-win-x64-setup.exe", "AI7-$($request.version)-win-x64-portable.zip")) 'staged'
        $hash = Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $root ('originals\' + $file.name))
        Assert-GuestCondition ($hash.Hash -eq $file.sha256) 'staged'
    }
    if ($request.action -ceq 'install') { return Invoke-GuestInstall }
    Assert-GuestCondition ($request.action -ceq 'first-start' -and $request.stage -ceq 'first-start') 'lease'
    return Invoke-GuestFirstStart
}

try {
    $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $lease = $request.lease
    if ($lease.runnerStartedAt -is [datetime]) {
        $lease.runnerStartedAt = $lease.runnerStartedAt.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    }
    $deadline = ([DateTimeOffset]$request.validUntil).UtcDateTime
    $root = (Get-Location).Path
    $installer = $lease.cellId -ceq 'installer-empty'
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
