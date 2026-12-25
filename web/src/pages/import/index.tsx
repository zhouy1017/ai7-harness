import type { ImportId } from "../../generated/ImportId";
import { useApp } from "../../shell/context";
import { randomId } from "../../transport/id";

/** 导入新书，由 T-202 做。现在只走通选文件这一步。 */
export function ImportPage() {
  const app = useApp();
  const choose = async (): Promise<void> => {
    try {
      const picked = await app.host.pickFile("word");
      if (!picked) return;
      const params = { import: randomId<ImportId>(), file: picked.token };
      await app.client.act({ name: "import.open", params });
    } catch (caught) {
      app.fail(caught, { choose_another_file: choose });
    }
  };
  return (
    <div class="ai7-sheet">
      <p>选一个稿件文件，先看看分成了哪几章，再决定要不要导进来。</p>
      <button type="button" class="primary" onClick={() => void choose()}>
        选择文件
      </button>
    </div>
  );
}
