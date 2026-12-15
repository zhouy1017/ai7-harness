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
Add-Type -AssemblyName System.Windows.Forms
$sample = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\SampleBooks\sample1.docx'))

function Get-ShortFileField {
  $field = [System.Windows.Automation.AutomationElement]::FocusedElement
  $script:fieldFailure = 34
  if (!$field) { return }
  if ($field.Current.ProcessId -ne $ProductId) { $script:fieldFailure = 35; return }
  if (!$field.Current.HasKeyboardFocus) { return }
  $script:fieldFailure = 36
  if ($field.Current.IsOffscreen -or $field.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit) { return }
  $script:fieldFailure = 37
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $fileName = $false
  for ($node = $field; $node -and $node.Current.ProcessId -eq $ProductId; $node = $walker.GetParent($node)) {
    if ($node.Current.AutomationId -in @('1148', 'FileNameControlHost')) { $fileName = $true }
    if ($node.Current.ClassName -eq '#32770') {
      if (!$fileName) { $script:fieldFailure = 43; return }
      if ($node.Current.Name -ceq $DialogTitle) { return $field }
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
$keys = [regex]::Replace($sample, '[+^%~(){}\[\]]', '{$0}')
[System.Windows.Forms.SendKeys]::SendWait('^a' + $keys)
$point = 39
$current = Get-ShortFileField
if (!$current -or ![System.Windows.Automation.Automation]::Compare($field, $current)) { exit $point }
$point = 40
$selection = $current.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
if ($selection.Current.Value -cne $sample) { exit $point }
$point = 41
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
