"""一台 Windows 测试机：执行命令、拷文件、在它的桌面会话里启动驱动。只用 ssh 和标准库。"""

import base64
import subprocess
import time

SSH = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "LogLevel=ERROR"]


class Failed(Exception):
    pass


class Machine:
    def __init__(self, role, name, home):
        self.role, self.name, self.home = role, name, home
        self.dir = f"C:/ai7/{home}"

    def shell(self, script, timeout=120, check=True):
        """执行一段 PowerShell，返回它写出来的字。"""
        head = "$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.Encoding]::UTF8\n"
        packed = base64.b64encode((head + script).encode("utf-16-le")).decode()
        done = subprocess.run(
            ["ssh", *SSH, self.name, f"powershell -NoProfile -EncodedCommand {packed}"],
            stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout, encoding="utf-8", errors="replace",
        )
        if check and done.returncode:
            raise Failed(f"{self.role}机上的命令没成：{(done.stderr or done.stdout).strip()[-600:]}")
        return done.stdout.strip()

    def alive(self):
        try:
            return self.shell("'在'", timeout=20) == "在"
        except (Failed, subprocess.TimeoutExpired):
            return False

    def put(self, files, folder=""):
        self._copy([*map(str, files), f"{self.name}:{self.dir}/{folder}"])

    def get(self, folder, to):
        self._copy(["-r", f"{self.name}:{self.dir}/{folder}", str(to)])

    def _copy(self, what):
        done = subprocess.run(["scp", "-q", *SSH, *what], stdin=subprocess.DEVNULL, capture_output=True, timeout=600)
        if done.returncode:
            raise Failed(f"{self.role}机拷不了文件：{done.stderr.decode('utf-8', 'replace').strip()[-600:]}")

    def desktop_ready(self):
        """有没有人登录在屏幕前。没有就开不了窗口，更输入不了。"""
        found = self.shell("@(Get-Process explorer -ErrorAction SilentlyContinue | Where-Object SessionId -ne 0).Count")
        return found != "0"

    def start(self, program, arguments, elevated=False):
        """在桌面会话里启动。默认和编辑自己双击一样，不带管理员权限。"""
        if not self.desktop_ready():
            raise Failed(f"无法输入：{self.role}机没有人登录桌面")
        level = "Highest" if elevated else "Limited"
        self.shell(f"""
$action = New-ScheduledTaskAction -Execute '{program}' -Argument '{arguments}' -WorkingDirectory '{self.dir}'
$who = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel {level}
$how = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 30) -AllowStartIfOnBatteries
Register-ScheduledTask -TaskName '{self.home}' -Action $action -Principal $who -Settings $how -Force | Out-Null
Start-ScheduledTask '{self.home}'""")

    def drive(self, group, only=None, minutes=12):
        """跑驱动的一组检查，等它做完。ssh 中途断了不要紧，驱动照跑，接着等就是。"""
        self.shell(f"Remove-Item -Recurse -Force '{self.dir}/out' -ErrorAction SilentlyContinue; exit 0")
        more = f' --only "{only}"' if only else ""
        self.start(f"{self.dir}/driver.exe", f'{group} --dir "{self.dir}"{more}')
        until = time.time() + minutes * 60
        while time.time() < until:
            try:
                state = self.shell(f"""
$end = (Get-Date).AddSeconds(25)
while ((Get-Date) -lt $end) {{
  if (Test-Path '{self.dir}/out/done') {{ 'done'; exit 0 }}
  if (Test-Path '{self.dir}/out/panic.txt') {{ Get-Content -Raw -Encoding UTF8 '{self.dir}/out/panic.txt'; exit 0 }}
  Start-Sleep -Milliseconds 500
}}""", timeout=60)
            except (Failed, subprocess.TimeoutExpired):
                time.sleep(3)
                continue
            if state == "done":
                return
            if state:
                raise Failed(f"驱动出错退出：{state}")
        raise Failed(f"{minutes} 分钟还没做完")

    def log_off(self):
        self.shell("logoff (Get-Process explorer | Where-Object SessionId -ne 0 | Select-Object -First 1).SessionId")
        for _ in range(20):
            if not self.desktop_ready():
                return
            time.sleep(1)
        raise Failed("注销了，桌面还在")

    def restart(self):
        """重启，等到它自己登录好。"""
        started = self.shell("(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.Ticks")
        self.shell("shutdown /r /t 0", check=False)
        until = time.time() + 300
        while time.time() < until:
            time.sleep(5)
            try:
                now = self.shell("(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.Ticks", timeout=20)
                if now != started and self.desktop_ready():
                    # 桌面刚出来时还在弹各种东西，等它静下来。
                    time.sleep(15)
                    return
            except (Failed, subprocess.TimeoutExpired):
                pass
        raise Failed("重启五分钟还没有登录好")

    def cut_off(self):
        """备好断网要用的一份安装包，并按程序拦住它们。不断整机的网，不然 ssh 也没了。"""
        self.shell(f"""
$here = '{self.dir}/blocked'
New-Item -ItemType Directory -Force $here | Out-Null
Copy-Item (Get-ChildItem '{self.dir}/packages/*-setup.exe' | Where-Object Name -notlike '*preview*') "$here/setup.exe"
Unblock-File "$here/setup.exe"
Copy-Item "$env:SystemRoot/System32/curl.exe" "$here/curl.exe"
$edge = @(Get-ChildItem 'C:/Program Files (x86)/Microsoft/EdgeWebView/Application/*/msedgewebview2.exe').FullName
foreach ($program in @("$here/setup.exe", "$here/curl.exe", "$here/AI7/AI7.exe", "$here/AI7/ai7-backend.exe") + $edge) {{
  New-NetFirewallRule -DisplayName '{self.home}' -Group '{self.home}' -Direction Outbound -Action Block -Program ($program -replace '/', '\\') | Out-Null
}}""")

    def clean(self):
        """收走自己的任务、进程、防火墙规则和目录，返回还剩下什么。"""
        return self.shell(f"""
$ErrorActionPreference = 'SilentlyContinue'
Unregister-ScheduledTask -TaskName '{self.home}' -Confirm:$false
Remove-NetFirewallRule -Group '{self.home}'
function Get-Ours {{ @(Get-CimInstance Win32_Process | Where-Object {{ ($_.ExecutablePath -like 'C:\\ai7\\{self.home}\\*') -or ($_.CommandLine -like '*C:\\ai7\\{self.home}\\*' -and $_.ProcessId -ne $PID) }}) }}
Get-Ours | ForEach-Object {{ Stop-Process -Id $_.ProcessId -Force }}
if (Test-Path '{self.dir}/installed') {{
  # 驱动装的，半路断了没有卸。装之前它核对过，这台机器上原来没有。
  foreach ($id in 'app.ai7.desktop', 'app.ai7.desktop.preview') {{
    $programs = "$env:LOCALAPPDATA/Programs/$id"
    if (Test-Path "$programs/uninstall.exe") {{ Start-Process "$programs/uninstall.exe" /S }}
    # 卸载程序另起一份自己来做，做完才删自己。
    foreach ($try in 1..60) {{ if (Test-Path "$programs/uninstall.exe") {{ Start-Sleep 1 }} }}
    foreach ($place in $programs, "$env:LOCALAPPDATA/$id", "$env:LOCALAPPDATA/$id.library") {{
      Remove-Item -Recurse -Force $place
      if (Test-Path $place) {{ '装过的 ' + $place }}
    }}
  }}
  if (Test-Path '{self.dir}/made-old-library') {{ Remove-Item -Recurse -Force "$env:LOCALAPPDATA/ai7" }}
}}
subst X: /D | Out-Null
foreach ($try in 1..10) {{
  Remove-Item -LiteralPath '\\\\?\\C:\\ai7\\{self.home}' -Recurse -Force
  if (-not (Test-Path '{self.dir}')) {{ break }}
  Start-Sleep -Milliseconds 500
}}
if (Test-Path '{self.dir}') {{ '目录' }}
Get-Ours | ForEach-Object {{ '进程 ' + $_.Name }}
if (Get-ScheduledTask '{self.home}') {{ '计划任务' }}
if (Get-NetFirewallRule -Group '{self.home}') {{ '防火墙规则' }}
exit 0""")
