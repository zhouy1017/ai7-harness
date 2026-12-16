# Two complete, consecutive samples must agree. A missed poll or an obscured,
# replaced or disabled control cancels the first observation.
function Get-UpgradeFocusIssue($State, $Dialog, $ProductId, $Button, $Native, $Control) {
  $previous = $State.Dialog -eq $Dialog -and $State.Product -eq $ProductId -and $State.Button -eq $Native
  $State.Clear()
  if (!$Native -or !$Control -or !$Control.HasKeyboardFocus) { return 22 }
  if ($Control.ProcessId -ne $ProductId -or $Control.NativeWindowHandle -ne $Native) { return 24 }
  if (!$Control.IsEnabled) { return 25 }
  if ($Control.IsOffscreen) { return 26 }
  if (([string]$Control.Name).Replace('&','').Trim() -cne $Button) { return 27 }
  if ($previous) { return 0 }
  $State.Dialog = $Dialog
  $State.Product = $ProductId
  $State.Button = $Native
  return 29
}
