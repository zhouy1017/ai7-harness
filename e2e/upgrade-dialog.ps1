param(
  [Parameter(Mandatory)][string]$DataRoot,
  [Parameter(Mandatory)][string]$Executable,
  [Parameter(Mandatory)][string]$Title,
  [Parameter(Mandatory)][string]$Button,
  [string]$Disclosure = '',
  [switch]$PressDefault
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'upgrade-focus.ps1')
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class UpgradeDialogMouse {
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hwnd, EnumProc proc, IntPtr param);
  delegate bool EnumProc(IntPtr hwnd, IntPtr param);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd,StringBuilder text,int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd,StringBuilder text,int max);
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hwnd,uint msg,IntPtr wParam,IntPtr lParam);
  public static bool ClickNamedButton(IntPtr dialog,string name) {
    bool clicked = false;
    EnumChildWindows(dialog,delegate(IntPtr hwnd,IntPtr unused) {
      var text = new StringBuilder(256);
      GetClassName(hwnd,text,text.Capacity);
      if (!String.Equals(text.ToString(),"Button",StringComparison.OrdinalIgnoreCase) || !IsWindowVisible(hwnd) || !IsWindowEnabled(hwnd)) return true;
      GetWindowText(hwnd,text,text.Capacity);
      if (text.ToString().Replace("&","").Trim() != name) return true;
      clicked = PostMessage(hwnd,0x00f5,IntPtr.Zero,IntPtr.Zero);
      return !clicked;
    },IntPtr.Zero);
    return clicked;
  }
  [StructLayout(LayoutKind.Sequential)] struct GUIThreadInfo {
    public uint size, flags;
    public IntPtr active, focus, capture, menuOwner, moveSize, caret;
    public int left, top, right, bottom;
  }
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUIThreadInfo info);
  [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint process);
  public static IntPtr FocusedChild(IntPtr dialog, uint product) {
    var info = new GUIThreadInfo { size = (uint)Marshal.SizeOf(typeof(GUIThreadInfo)) };
    uint process;
    if (dialog == IntPtr.Zero || dialog != GetForegroundWindow() || !GetGUIThreadInfo(0, ref info) ||
        info.active != dialog || !IsChild(dialog, info.focus) ||
        GetWindowThreadProcessId(info.focus, out process) == 0 || process != product) return IntPtr.Zero;
    return info.focus;
  }
  // No focus transfer to a particular button. Enter must exercise the product's own default.
  public static bool PressFocused(IntPtr dialog, uint product, IntPtr button) {
    if (button == IntPtr.Zero || !IsWindowEnabled(button) || !IsWindowVisible(button) ||
        FocusedChild(dialog, product) != button) return false;
    keybd_event(13,0,0,UIntPtr.Zero);
    keybd_event(13,0,2,UIntPtr.Zero);
    return true;
  }
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
}
'@
$desktop = [System.Windows.Automation.AutomationElement]::RootElement
$children = [System.Windows.Automation.TreeScope]::Children
$descendants = [System.Windows.Automation.TreeScope]::Descendants
$nameProperty = [System.Windows.Automation.AutomationElement]::NameProperty
$windowName = [System.Windows.Automation.PropertyCondition]::new($nameProperty, $Title)
$buttonName = [System.Windows.Automation.PropertyCondition]::new($nameProperty, $Button)
$deadline = [DateTime]::UtcNow.AddSeconds(50)
$sawDialog = $false
$sawDisclosure = $false
$focusIssue = 22
$stable = @{}
$rootArgument = '(?:^|\s)--data-root\s+"?' + [regex]::Escape($DataRoot) + '"?(?:\s|$)'
while ([DateTime]::UtcNow -lt $deadline) {
  $observed = $false
  $matching = @(foreach ($candidate in $desktop.FindAll($children, $windowName)) {
    $owner = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $candidate.Current.ProcessId)
    if ($owner -and $owner.ExecutablePath -eq $Executable -and $owner.CommandLine -match $rootArgument) { $candidate }
  })
  if ($matching.Count -gt 1) { exit 30 }
  foreach ($window in $matching) {
    $sawDialog = $true
    if ($Disclosure) {
      $text = $window.FindAll($descendants, [System.Windows.Automation.Condition]::TrueCondition)
      # The title can appear before the accessible text. Require all sentences in the same
      # visible dialog on this poll, within the original deadline and before sending any input.
      $ready = $true
      foreach ($sentence in ($Disclosure -split '\|')) {
        if (!($text | Where-Object { !$_.Current.IsOffscreen -and ([string]$_.Current.Name).Contains($sentence) })) {
          $ready = $false
          break
        }
      }
      if (!$ready) { continue }
    }
    $sawDisclosure = $true
    $hwnd = [IntPtr]$window.Current.NativeWindowHandle
    if ($PressDefault) {
      $observed = $true
      if ($hwnd -eq [IntPtr]::Zero -or [UpgradeDialogMouse]::GetForegroundWindow() -ne $hwnd) {
        $stable.Clear()
        $focusIssue = 28
        if ($hwnd -ne [IntPtr]::Zero) { [void][UpgradeDialogMouse]::SetForegroundWindow($hwnd) }
        continue
      }
      $product = $window.Current.ProcessId
      $native = [UpgradeDialogMouse]::FocusedChild($hwnd, $product)
      try {
        $focused = $null
        if ($native -ne [IntPtr]::Zero) {
          $focused = [System.Windows.Automation.AutomationElement]::FromHandle($native).Current
        }
        $focusIssue = Get-UpgradeFocusIssue $stable $hwnd $product $Button $native.ToInt32() $focused
      } catch [System.Windows.Automation.ElementNotAvailableException] {
        $stable.Clear()
        $focusIssue = 29
      }
      if ($focusIssue -ne 0) { continue }
      if ([UpgradeDialogMouse]::PressFocused($hwnd, $product, $native)) { exit 0 }
      $focusIssue = 29
      continue
    }
    [void][UpgradeDialogMouse]::SetForegroundWindow($hwnd)
    if ([UpgradeDialogMouse]::ClickNamedButton($hwnd,$Button)) { exit 0 }
    foreach ($control in $window.FindAll($descendants, $buttonName)) {
      if (!$control.Current.IsEnabled -or $control.Current.IsOffscreen) { continue }
      # Task Dialog may expose the visible caption as a Text child of a push button.
      $rect = $control.Current.BoundingRectangle
      if ($rect.IsEmpty -or $rect.Width -le 0 -or $rect.Height -le 0) { continue }
      $point = [System.Windows.Point]::new($rect.Left + $rect.Width / 2, $rect.Top + $rect.Height / 2)
      # Only click the named element in the dialog's client area. The title bar can have a "Close" control too.
      $coordinates = [IntPtr](([int]$point.Y -shl 16) -bor ([int]$point.X -band 65535))
      if ([UpgradeDialogMouse]::SendMessage($hwnd,0x0084,[IntPtr]::Zero,$coordinates).ToInt32() -ne 1) { continue }
      $hit = [System.Windows.Automation.AutomationElement]::FromPoint($point)
      if ($hit.Current.ProcessId -ne $window.Current.ProcessId) { continue }
      $action = $null
      if ($control.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$action)) {
        $action.Invoke()
        exit 0
      }
      if ([UpgradeDialogMouse]::SetCursorPos([int]$point.X,[int]$point.Y)) {
        [UpgradeDialogMouse]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
        [UpgradeDialogMouse]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
        exit 0
      }
    }
  }
  if (!$observed) { $stable.Clear() }
  Start-Sleep -Milliseconds 150
}
# No window text, paths or process details cross the boundary.
if (!$sawDialog) { exit 20 }
if (!$sawDisclosure) { exit 21 }
if ($PressDefault) { exit $focusIssue }
exit 23
