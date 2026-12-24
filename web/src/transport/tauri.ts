import { Channel, invoke } from "@tauri-apps/api/core";
import { toFailure, type Host } from "./host";

/** 壳的四个命令，见 `desktop/src/app.rs`。 */
export const tauriHost: Host = {
  connect(onFrame, onCloseAsked) {
    const frames = new Channel<ArrayBuffer>((frame) =>
      onFrame(new Uint8Array(frame)),
    );
    const closeAsked = new Channel<null>(onCloseAsked);
    return call("connect", { frames, closeAsked });
  },
  send: (frame) => call("send", frame),
  saveCopy: (name, text) => call("save_copy", { name, text }),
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
