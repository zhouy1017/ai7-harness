/** A failed ready call does not establish a library version or a safe upgrade. Never show the child process's output. */
export function serviceStartupMessage(phase: string, code: string, runtime?: { isPackaged: boolean; journey: string | undefined }) {
  if (phase !== 'service-ready') return null;
  // An unattended source journey already receives the fixed startup trace. No operator can dismiss a native dialog.
  if (runtime && !runtime.isPackaged && runtime.journey) return null;
  const close = (message: string) => ({ kind: 'close' as const, title: 'AI7 未能启动', message });
  switch (code) {
    case 'SERVICE_LAUNCH_INVALID':
    case 'SERVICE_READINESS_INVALID':
    case 'SERVICE_PROTOCOL_FAILED':
    case 'SERVICE_RESPONSE_INVALID':
      return close('无法确认 AI7 的各部分能一起工作。请关闭所有 AI7 窗口，从同一份完整的安装中重新启动。请保留原书库。');
    case 'SERVICE_TIMEOUT':
    case 'SERVICE_STOP_TIMEOUT':
      return close('等待 AI7 启动或退出的时间过长。请等它完全退出，再重新打开。若问题持续，请保留原书库并联系支持人员。');
    case 'SERVICE_STOPPED':
    case 'SERVICE_UNAVAILABLE':
    case 'SERVICE_WRITE_FAILED':
      return close('启动期间与本机的连接中断。请保留原书库，确认 AI7 已完全退出后再打开。若仍无法启动，请联系支持人员。');
    default: return null;
  }
}
