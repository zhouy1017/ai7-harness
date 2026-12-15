# Windows guest only. Never activate or send keys to another process.
param(
  [Parameter(Mandatory)][int]$ProductId,
  [Parameter(Mandatory)][string]$DialogTitle
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
$sample = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\SampleBooks\sample1.docx'))

function Get-ShortFileField {
  $field = [System.Windows.Automation.AutomationElement]::FocusedElement
  if (!$field -or $field.Current.ProcessId -ne $ProductId -or !$field.Current.HasKeyboardFocus -or
      $field.Current.IsOffscreen -or $field.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit) { return }
  $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $fileName = $false
  for ($node = $field; $node -and $node.Current.ProcessId -eq $ProductId; $node = $walker.GetParent($node)) {
    if ($node.Current.AutomationId -in @('1148', 'FileNameControlHost')) { $fileName = $true }
    if ($node.Current.ClassName -eq '#32770') {
      if ($fileName -and $node.Current.Name -ceq $DialogTitle) { return $field }
      return
    }
  }
}

$deadline = [DateTime]::UtcNow.AddSeconds(15)
do {
  $field = Get-ShortFileField
  if ($field) { break }
  Start-Sleep -Milliseconds 50
} while ([DateTime]::UtcNow -lt $deadline)
if (!$field) { exit 1 }

# Send a fixed path once, checking the original dialog and selection again before Enter.
$keys = [regex]::Replace($sample, '[+^%~(){}\[\]]', '{$0}')
[System.Windows.Forms.SendKeys]::SendWait('^a' + $keys)
$current = Get-ShortFileField
if (!$current -or ![System.Windows.Automation.Automation]::Compare($field, $current)) { exit 1 }
$selection = $current.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
if ($selection.Current.Value -cne $sample) { exit 1 }
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
