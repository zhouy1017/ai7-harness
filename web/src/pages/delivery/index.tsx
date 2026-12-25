import { Soon } from "../../shell/pieces";
import type { Session } from "../manuscript/session";

/** 交付：导出 Word 的入口在这里，由 T-209 接上。 */
export function DeliveryPage(_: { session: Session }) {
  return (
    <div class="ai7-sheet">
      <Soon />
    </div>
  );
}
