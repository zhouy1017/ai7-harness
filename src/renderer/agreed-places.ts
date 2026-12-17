import type { RendererApi } from '../shared/protocol.js';
import type { AgreedPlace } from '../shared/protocol/returned-agreement.js';
import { RULE_NOTE_SENTENCES } from '../shared/protocol/rule-note.js';
import { agreementAsk } from './rule-note.js';

export const AGREED_PLACES_WORDS = {
  typed: '这一处已和作者谈定。你的改动已保存，协商记录没有变。',
  close: '收起', state: { consensus: '双方共识', retained: '尊重作者保留' },
} as const;

/**
 * What was settled with the author, beside the manuscript (Issue #1935). The editor's own typing is never refused: the first edit in a
 * settled paragraph is told so once. A change AI7 was refused there gets its way on here, whichever of its paths asked.
 */
export function mountAgreedPlaces({ api, bookId, branchId, setStatus, errorMessage }: {
  api: Pick<RendererApi, 'listAgreedPlaces' | 'readAgreement' | 'recordAgreement'>;
  bookId: string; branchId: string;
  setStatus(message: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
}): { readonly element: HTMLElement; typed(blockId: string): void; ask(): Promise<void> } {
  const element = document.createElement('section'), told = new Set<string>();
  element.className = 'agreed-places attention-note'; element.hidden = true;
  element.setAttribute('aria-label', '已和作者谈定的地方');
  let settled: readonly AgreedPlace[] = [];
  const read = async (): Promise<void> => { settled = await api.listAgreedPlaces({ bookId, branchId }); };
  // Without the list nothing is lost: the service refuses on its own, and the next refusal reads it again.
  void read().catch(() => undefined);
  const paragraph = (text: string): HTMLElement => { const node = document.createElement('p'); node.textContent = text; return node; };

  return {
    element,
    typed(blockId) {
      if (told.has(blockId) || !settled.some((place) => place.ranges.some((range) => range.blockId === blockId))) return;
      told.add(blockId);
      setStatus(AGREED_PLACES_WORDS.typed);
    },
    async ask() {
      try { await read(); } catch (error) { setStatus(errorMessage(error, '无法读取协商记录，请稍后再试。'), 'error'); return; }
      const close = document.createElement('button');
      close.type = 'button'; close.className = 'quiet'; close.textContent = AGREED_PLACES_WORDS.close;
      close.addEventListener('click', () => { element.hidden = true; element.replaceChildren(); });
      const list = document.createElement('ul');
      // One exchange may have settled several passages; it is reopened once for all of them.
      const exchanges = new Map(settled.map((place) => [`${place.ref.exportId}/${place.ref.threadId}`, place.ref]));
      for (const [key, ref] of exchanges) {
        const places = settled.filter((place) => `${place.ref.exportId}/${place.ref.threadId}` === key), item = document.createElement('li');
        item.append(paragraph(`${AGREED_PLACES_WORDS.state[places[0]!.state]}　${places.map((place) => `「${place.quote}」`).join('、')}`),
          agreementAsk(ref, { api, errorMessage, reopened: () => { void read().catch(() => undefined); } }));
        list.append(item);
      }
      element.replaceChildren(paragraph(RULE_NOTE_SENTENCES.agreed), list, close);
      element.hidden = exchanges.size === 0;
      if (exchanges.size > 0) list.querySelector('button')?.focus();
    },
  };
}
