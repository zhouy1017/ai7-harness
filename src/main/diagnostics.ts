import { mkdir, writeFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isSoftwareVersion, parseBuildIdentity, type BuildIdentity } from '../shared/build-identity.js';

/** Pure, allowlisted diagnostics projection. Never accepts a filesystem root to crawl. */
export const DIAGNOSTICS_CHANNELS = {
  listCrashRecords: 'ai7:diagnostics:list-crashes',
  exportDiagnosticsBundle: 'ai7:diagnostics:export',
  revealDiagnosticsLocation: 'ai7:diagnostics:reveal',
} as const;

export const CRASH_KINDS = ['render-process-gone', 'child-process-gone', 'uncaughtException', 'unhandledRejection', 'service-exit'] as const;
export type CrashKind = typeof CRASH_KINDS[number];
export interface CrashRecord {
  instant: string;
  kind: CrashKind;
  reason: string;
  exitCode: number | null;
  appVersion: string;
  /** Missing on older crash records; never reconstruct historical provenance from the current build. */
  buildIdentity?: BuildIdentity | null;
  /** The store's schema revision (数据库修订) this build writes — not the Data Version, which is far smaller (Issue #967). */
  schemaRevision: number;
  protocol: number;
  platform: string;
  arch: string;
  electron: string;
  uptimeSeconds: number;
  stack: string;
}
export interface DiagnosticsApi {
  listCrashRecords(): Promise<CrashRecord[]>;
  exportDiagnosticsBundle(): Promise<{ state: 'exported' | 'cancelled' }>;
  revealDiagnosticsLocation(): Promise<{ state: 'requested' }>;
}
declare module '../shared/protocol.js' {
  interface RendererApi extends DiagnosticsApi {}
}

const VERSION = /^[0-9]+(?:\.[0-9]+)*(?:[-+][a-zA-Z0-9.-]+)?$/u;
function version(value: unknown): string {
  return typeof value === 'string' && (isSoftwareVersion(value) || VERSION.test(value)) ? value : 'unknown';
}
function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

/** Retain only frame coordinates. Function names, messages, source excerpts and URLs can carry manuscript bytes.
 * Replacing the entire frame location also covers encoded paths, spaces, UNC paths and query strings. */
export function redactDiagnosticStack(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return '';
  return value.split(/\r?\n/u).slice(0, 100).map((line) => {
    const frame = /^\s*at .+?:(\d{1,9}):(\d{1,9})\)?\s*$/u.exec(line.split('?')[0] ?? '');
    return frame ? `    at <redacted-path>:${frame[1]}:${frame[2]}` : '<redacted>';
  }).join('\n');
}

// Closed causes only. No operation arguments, child stderr or exception messages.
const SERVICE_FAILURES = [
  'service-process-exit', 'service-process-error', 'service-write', 'service-pipe', 'service-frame',
  'service-response', 'service-order', 'service-operation', 'service-timeout-review', 'service-timeout-marks',
  'service-timeout-evaluation', 'service-timeout-other',
] as const;
export type ServiceFailure = { readonly reason: typeof SERVICE_FAILURES[number]; readonly exitCode: number | null };

const REASONS = new Set<string>([...SERVICE_FAILURES, 'clean-exit', 'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure', 'memory-eviction', 'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError']);
export function sanitizeCrashRecord(input: Partial<CrashRecord>): CrashRecord {
  const instant = typeof input.instant === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(input.instant)
    ? input.instant : '1970-01-01T00:00:00.000Z';
  let buildIdentity: BuildIdentity | null = null;
  try {
    const parsed = parseBuildIdentity(input.buildIdentity);
    if (parsed.softwareVersion === input.appVersion) buildIdentity = parsed;
  } catch { /* Older, malformed or contradictory record: provenance unknown. */ }
  return {
    instant,
    kind: CRASH_KINDS.includes(input.kind!) ? input.kind! : 'uncaughtException',
    reason: REASONS.has(input.reason ?? '') ? input.reason! : '<redacted>',
    exitCode: typeof input.exitCode === 'number' && Number.isInteger(input.exitCode) ? input.exitCode : null,
    appVersion: version(input.appVersion), buildIdentity, schemaRevision: count(input.schemaRevision), protocol: count(input.protocol),
    platform: ['win32', 'darwin', 'linux'].includes(input.platform ?? '') ? input.platform! : 'unknown',
    arch: ['x64', 'arm64'].includes(input.arch ?? '') ? input.arch! : 'unknown',
    electron: version(input.electron), uptimeSeconds: count(input.uptimeSeconds),
    stack: redactDiagnosticStack(input.stack),
  };
}

function safePreferences(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(safePreferences);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/secret|token|key/iu.test(key))
    .map(([key, item]) => [key, safePreferences(item)]));
  // View preferences may contain book IDs; arbitrary strings are not diagnostics metadata.
  if (typeof value === 'string') return '<redacted>';
  return typeof value === 'number' || typeof value === 'boolean' || value === null ? value : null;
}

export interface DiagnosticsInputs {
  facts: Omit<CrashRecord, 'instant' | 'kind' | 'reason' | 'exitCode' | 'stack'> & {
    /** The Data Version (数据版本), named apart from the schema revision (数据库修订) (Issue #967). */
    dataVersion: number; policySetVersion: string; node: string; locale: string; windowCount: number;
  };
  crashes: readonly Partial<CrashRecord>[];
  preferences: unknown;
  /** Already-collected files only; arbitrary fixture entries are deliberately ignored. No product log files exist. */
  fixtureTree?: Readonly<Record<string, string>>;
}

export function buildDiagnosticsBundle(inputs: DiagnosticsInputs): Readonly<Record<string, string>> {
  const facts = sanitizeCrashRecord(inputs.facts);
  const files: Record<string, string> = {
    'summary.json': JSON.stringify({
      appVersion: facts.appVersion, buildIdentity: facts.buildIdentity, dataVersion: count(inputs.facts.dataVersion), schemaRevision: facts.schemaRevision, protocol: facts.protocol,
      policySetVersion: (inputs.facts.policySetVersion === 'no-policy-lock' || /^v\d+$/u.test(inputs.facts.policySetVersion)) ? inputs.facts.policySetVersion : 'unknown',
      platform: facts.platform, arch: facts.arch, electron: facts.electron, node: version(inputs.facts.node),
      locale: /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u.test(inputs.facts.locale) ? inputs.facts.locale : 'unknown',
      uptimeSeconds: facts.uptimeSeconds, windowCount: count(inputs.facts.windowCount),
      preferences: safePreferences(inputs.preferences), logs: '无日志文件',
    }, null, 2),
    // 数据版本 and 数据库修订 named apart (Issue #967): the Data Version is the compatibility number, the revision the store's own.
    'README.txt': `AI7 本机诊断包\n数据版本 ${count(inputs.facts.dataVersion)} · 数据库修订 ${facts.schemaRevision}\n` + '包含软件版本、数据版本、数据库修订、协议与策略集版本、运行环境、脱敏的本机偏好及最多 30 条崩溃记录。\n崩溃记录仅保留错误类别与堆栈坐标；消息、函数名、路径、查询参数及任意文本均已移除。\n无日志文件。AI7 不持久化主进程或服务日志。\n不含数据库、书稿、暂存 DOCX、导出文件、模型缓存、凭据库或密钥文件。\n仅写入所选本机文件夹，不联网、不上传。\n',
  };
  inputs.crashes.slice(-30).map(sanitizeCrashRecord).forEach((record, index) => {
    files[`crashes/${String(index + 1).padStart(2, '0')}-${record.kind}.json`] = JSON.stringify(record, null, 2);
  });
  return files;
}

/** Exclusive folder creation prevents overwriting or retaining unrelated files in an existing bundle. */
export async function writeDiagnosticsBundle(parent: string, inputs: DiagnosticsInputs, now = new Date()): Promise<string> {
  const files = buildDiagnosticsBundle(inputs);
  const stem = `AI7 诊断 ${now.toISOString().replaceAll(':', '-')}`;
  let folder = join(parent, stem);
  for (let suffix = 0; ; suffix++) {
    folder = join(parent, `${stem}${suffix === 0 ? '' : ` ${suffix}`}`);
    try { await mkdir(folder, { mode: 0o700 }); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || suffix >= 100) throw error; }
  }
  try {
    await mkdir(join(folder, 'crashes'), { mode: 0o700 });
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(folder, name)), { recursive: true });
      await writeFile(join(folder, name), content, { flag: 'wx', mode: 0o600 });
    }
    return folder;
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}
