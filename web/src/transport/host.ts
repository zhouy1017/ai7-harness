import type { ServiceError } from "../generated/ServiceError";
import { ServiceFailure } from "./frame";

/** 壳给页面的全部能力。正式的在 `tauri.ts`；没有别的路可以联网或读文件。 */
export interface Host {
  /**
   * 接上服务。连上后 `onFrame` 先收到 `Welcome`；收到空的一帧表示断了，那时再接一次。
   * 壳决定要不要重启服务，不再启动时这里抛 `ServiceFailure`。
   */
  connect(
    onFrame: (frame: Uint8Array) => void,
    onCloseAsked: () => void,
  ): Promise<void>;
  /** 转发一帧。抛错就确定没有转出去；转出去的一定会有应答。 */
  send(frame: Uint8Array): Promise<void>;
  /** 让编辑选个地方存成文件。编辑取消了就返回 `false`。 */
  saveCopy(name: string, text: string): Promise<boolean>;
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
