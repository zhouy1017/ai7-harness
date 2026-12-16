import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Drive the same decision function with plain records. No window, adapter, credential or native input.
it('admits only two observations of the same enabled visible focused upgrade button', () => {
  const shell = process.platform === 'win32'
    ? join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe') : 'pwsh';
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    . ./e2e/upgrade-focus.ps1
    $control = @{ProcessId=43; NativeWindowHandle=27; Name='&Confirm'; IsEnabled=$true; IsOffscreen=$false; HasKeyboardFocus=$true}
    $state = @{}
    function Get-Result([hashtable]$change = @{}, [int]$dialog = 15, [int]$native = 27) {
      $now = $control.Clone()
      foreach ($key in $change.Keys) { $now[$key] = $change[$key] }
      Get-UpgradeFocusIssue $state $dialog 43 'Confirm' $native $now
    }
    Get-Result
    Get-Result @{IsOffscreen=$true}
    Get-Result
    Get-Result @{} 16
    Get-Result @{} 16
    Get-Result @{ProcessId=44}
    Get-Result @{Name='Cancel'}
    Get-Result @{IsEnabled=$false}
    Get-Result @{HasKeyboardFocus=$false}
    Get-Result @{} 15 0
    Get-Result @{NativeWindowHandle=28}
    Get-Result
    Get-Result
  `;
  const actual = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 15_000,
  }).trim().split(/\s+/u).map(Number);
  expect(actual).toEqual([29, 26, 29, 29, 0, 24, 27, 25, 22, 22, 24, 29, 0]);
});

it('keeps default activation separate from the named click and exposes only fixed positions', () => {
  const read = (path: string) => readFileSync(new URL('../../e2e/' + path, import.meta.url), 'utf8');
  const helper = read('upgrade-dialog.ps1');
  const source = read('run-j12.mjs');
  const call = helper.indexOf('::PressFocused(');
  expect(call).toBeGreaterThan(helper.indexOf('Get-UpgradeFocusIssue'));
  expect(helper.indexOf('::ClickNamedButton(')).toBeGreaterThan(call);
  expect(helper.match(/::PressFocused\(/gu)).toHaveLength(1);
  expect(helper).not.toMatch(/\.SetFocus\(|Set-ExecutionPolicy/u);
  expect(read('upgrade-dialog.mjs')).not.toMatch(/ExecutionPolicy/u);
  for (let code = 20; code <= 30; code++) {
    expect(source).toContain("case " + code + ": throw journeyCheckFailure('J-12', 'upgrade-native-");
  }
});
