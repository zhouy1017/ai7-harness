import { Channel, invoke } from "@tauri-apps/api/core";
import { type Dropped, type Host, type Picked, toFailure } from "./host";

/** 壳的命令，见 `desktop/src/app.rs`。 */
export const tauriHost: Host = {
  connect(onFrame, onCloseAsked, onDropped) {
    const frames = new Channel<ArrayBuffer>((frame) =>
      onFrame(new Uint8Array(frame)),
    );
    const closeAsked = new Channel<null>(onCloseAsked);
    const dropped = new Channel<Dropped>(onDropped);
    return call("connect", { frames, closeAsked, dropped });
  },
  send: (frame) => call("send", frame),
  saveCopy: (name, text) => call("save_copy", { name, text }),
  // 编辑取消时壳回的是空值。
  pickFile: async (kind) =>
    (await call<Picked | null>("pick_file", { kind })) ?? undefined,
  pickSave: async (kind, name) =>
    (await call<Picked | null>("pick_save", { kind, name })) ?? undefined,
  pickFolder: async () =>
    (await call<string | null>("pick_folder", {})) ?? undefined,
  answerClose: (close) => call("answer_close", { close }),
};

async function call<T>(
  command: string,
  args: Uint8Array | Record<string, unknown>,
): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (caught) {
    throw toFailure(caught);
  }
}
