# Windows guest only. Never activate or send keys to another process.
param(
  [Parameter(Mandatory)][int]$ProductId,
  [Parameter(Mandatory)][string]$DialogTitle
)
$ErrorActionPreference = 'Stop'
# Return only fixed exit positions to short-controller.mjs. A failure before
# script entry (including a policy refusal) has no script position.
$point = 33
trap { exit $script:point }
# Private numeric entry marker, consumed only by short-process.mjs on failure.
[Console]::Out.Write(184805)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
# Use one native Unicode key sequence even with a different keyboard layout.
# Do not activate a window. Only the focused product dialog can receive input.
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ShortPickerKeys {
  [StructLayout(LayoutKind.Sequential)] struct Key {
    public ushort vk, scan;
    public uint flags, time;
    public UIntPtr extra;
  }
  [StructLayout(LayoutKind.Sequential)] struct Mouse {
    public int x, y;
    public uint data, flags, time;
    public UIntPtr extra;
  }
  [StructLayout(LayoutKind.Explicit)] struct Payload {
    [FieldOffset(0)] public Key key;
    [FieldOffset(0)] public Mouse mouse;
  }
  [StructLayout(LayoutKind.Sequential)] struct Input {
    public uint type;
    public Payload payload;
  }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] keys, int size);
  public static bool Foreground(int handle) {
    return handle != 0 && GetForegroundWindow() == new IntPtr(handle);
  }
  public static bool Send(int handle, string sample, bool enter) {
    var keys = new Input[enter ? 2 : sample.Length * 2];
    for (int i = 0; i < keys.Length; i++) {
      keys[i].type = 1;
      keys[i].payload.key.vk = enter ? (ushort)13 : (ushort)0;
      keys[i].payload.key.scan = enter ? (ushort)0 : (ushort)sample[i / 2];
      keys[i].payload.key.flags = (enter ? 0u : 4u) | ((i & 1) == 0 ? 0u : 2u);
    }
    return Foreground(handle) && SendInput((uint)keys.Length, keys, Marshal.SizeOf(typeof(Input))) == keys.Length;
  }
}
'@
$sample = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\SampleBooks\sample1.docx'))

function Get-ShortFileField {
  $field = [System.Windows.Automation.AutomationElement]::FocusedElement
  $script:fieldFailure = 34
  if (!$field) { return }
  if ($field.Current.ProcessId -ne $ProductId) { $script:fieldFailure = 35; return }
  if (!$field.Current.HasKeyboardFocus) { return }
  $script:fieldFailure = 36
  if (!$field.Current.IsEnabled -or $field.Current.IsOffscreen -or $field.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit) { return }
  $script:fieldFailure = 37
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $fileName = $false
  for ($node = $field; $node -and $node.Current.ProcessId -eq $ProductId; $node = $walker.GetParent($node)) {
    if ($node.Current.AutomationId -in @('1148', 'FileNameControlHost')) { $fileName = $true }
    if ($node.Current.ClassName -eq '#32770') {
      if (!$fileName) { $script:fieldFailure = 43; return }
      if ($node.Current.Name -ceq $DialogTitle -and [ShortPickerKeys]::Foreground($node.Current.NativeWindowHandle)) {
        $script:dialogHandle = $node.Current.NativeWindowHandle
        return $field
      }
      return
    }
  }
}

$point = 42
$deadline = [DateTime]::UtcNow.AddSeconds(15)
do {
  $field = Get-ShortFileField
  if ($field) { break }
  Start-Sleep -Milliseconds 50
} while ([DateTime]::UtcNow -lt $deadline)
if (!$field) { exit $fieldFailure }

# Send a fixed path once, checking the original dialog and selection again before Enter.
$point = 38
$original = $dialogHandle
$initial = $field.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
if ($initial.Current.IsReadOnly -or $initial.Current.Value -cne '') { exit $point }
if (![ShortPickerKeys]::Send($original, $sample, $false)) { exit $point }
# Input can return before the other process has consumed the whole path.
# Poll the same focused field without retyping. Never report any part of its value.
$deadline = [DateTime]::UtcNow.AddSeconds(3)
do {
  $point = 39
  $current = Get-ShortFileField
  if (!$current -or $dialogHandle -ne $original -or ![System.Windows.Automation.Automation]::Compare($field, $current)) { exit $point }
  $point = 40
  $selection = $current.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
  $typed = $selection.Current.Value
  if ([string]::Equals($typed, $sample, [StringComparison]::Ordinal)) { break }
  if ([DateTime]::UtcNow -ge $deadline) {
    if ([string]::IsNullOrEmpty($typed)) { exit 59 }
    if ($sample.StartsWith($typed, [StringComparison]::Ordinal)) { exit 60 }
    if ([string]::Equals($typed, $sample, [StringComparison]::OrdinalIgnoreCase)) { exit 61 }
    exit 62
  }
  Start-Sleep -Milliseconds 50
} while ($true)
$point = 41
if (![ShortPickerKeys]::Send($original, $sample, $true)) { exit $point }
