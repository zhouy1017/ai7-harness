import type { FileToken } from "../generated/FileToken";
import type { ServiceError } from "../generated/ServiceError";
import { ServiceFailure } from "./frame";

/** 稿件文件（.docx、.doc），还是备份包（.zip）。 */
export type FileKind = "word" | "package";

/** 编辑在系统对话框里选好的文件。壳已经把令牌和路径告诉了服务。 */
export interface Picked {
  token: FileToken;
  /** 给编辑看是哪一个；写备份、核对备份这两件事也要它。 */
  path: string;
}

/** 编辑拖进窗口的东西：能读的稿件文件，不收的，或者服务没接上、没法读的。 */
export type Dropped =
  | { file: Picked }
  | { refused: "several" | "not_word" }
  | { error: ServiceError };

/** 壳给页面的全部能力。正式的在 `tauri.ts`；没有别的路可以联网或读文件。 */
export interface Host {
  /**
   * 接上服务。连上后 `onFrame` 先收到 `Welcome`；收到空的一帧表示断了，那时再接一次。
   * 壳决定要不要重启服务，不再启动时这里抛 `ServiceFailure`。
   */
  connect(
    onFrame: (frame: Uint8Array) => void,
    onCloseAsked: () => void,
    onDropped: (dropped: Dropped) => void,
  ): Promise<void>;
  /** 转发一帧。抛错就确定没有转出去；转出去的一定会有应答。 */
  send(frame: Uint8Array): Promise<void>;
  /** 让编辑选个地方存成文件。编辑取消了就返回 `false`。 */
  saveCopy(name: string, text: string): Promise<boolean>;
  /** 让编辑选一个要读的文件。编辑取消了就没有。 */
  pickFile(kind: FileKind): Promise<Picked | undefined>;
  /** 让编辑选个地方，由服务去写。`name` 是建议的文件名。编辑取消了就没有。 */
  pickSave(kind: FileKind, name: string): Promise<Picked | undefined>;
  /** 让编辑选一个文件夹，返回它的路径。编辑取消了就没有。 */
  pickFolder?(): Promise<string | undefined>;
  /** 答复关闭窗口：可以关了，还是先留着。 */
  answerClose(close: boolean): Promise<void>;
}

/** 壳的命令抛出来的东西。认不出来的，当作两边对不上。 */
export function toFailure(caught: unknown): ServiceFailure {
  if (caught instanceof ServiceFailure) return caught;
  if (typeof caught === "object" && caught !== null && "code" in caught) {
    return new ServiceFailure(caught as ServiceError);
  }
  return new ServiceFailure({
    code: "FRAME_MALFORMED",
    reason: { kind: "unknown_message" },
    next: "restart_app",
    retryable: false,
    scope: "service",
    detail: String(caught),
  });
}
