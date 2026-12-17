import type { RendererApi } from '../shared/protocol.js';
import type { ContentRange } from '../shared/protocol/editorial-content.js';
import type { AgreedPlace } from '../shared/protocol/returned-agreement.js';
import { agreementAsk, RULE_NOTE_WORDS } from './rule-note.js';

export const AGREED_PLACES_WORDS = {
  typed: (quote: string) => `「${quote}」已和作者谈定。你可以继续改，协商记录不会变。`,
  refused: (quotes: readonly string[], count: number) => `没有写入：${quotes.map((quote) => `「${quote}」`).join('、')}和作者已经谈定${count > 1 ? `（共 ${count} 处）` : ''}。`,
  notWritten: '没有写入：这处和作者已经谈定。', moved: '没有写入：这处刚刚有变化，请再试一次。',
  skip: (held: number, rest: number, act = '换') => `跳过谈定的 ${held} 处，${act}其余 ${rest} 处`, close: '收起', known: '知道了',
} as const;

/** One write AI7 was refused, and how the surface that asked for it goes on. */
export interface AgreedRefusal {
  /** Each change that was to be written, and where; places written together share one `id`. Only what was settled at one of these is asked about. */
  readonly targets: readonly { readonly id: string; readonly range: ContentRange }[];
  /** `保持原定`: these changes are closed, so nothing asks about them again. */
  keep(ids: readonly string[]): Promise<void>;
  /** The others can be written without them. */
  skip?(ids: readonly string[]): void;
  /** What is done with the others, when it is not a replacement. */
  readonly skipAct?: '应用';
  /** The bar is gone. The editor goes on from where this puts them. */
  back(outcome: 'kept' | 'reopened' | 'closed'): void;
}
export interface AgreedPlaces {
  readonly element: HTMLElement;
  /** The editor typed in this paragraph. */
  typed(blockId: string): void;
  /** The caret stands in this paragraph now. */
  moved(blockId: string): void;
  ask(refusal: AgreedRefusal): Promise<void>;
}

const shortened = (quote: string): string => { const characters = [...quote]; return characters.length > 24 ? `${characters.slice(0, 24).join('')}…` : quote; };
const overlaps = (a: ContentRange, b: ContentRange): boolean => a.blockId === b.blockId && a.fromGrapheme < b.toGrapheme && b.fromGrapheme < a.toGrapheme;
const exchangeOf = ({ ref }: AgreedPlace): string => `${ref.exportId}/${ref.threadId}`;

/**
 * What was settled with the author, in one bar below the manuscript (Issue #1935). The editor's own typing is never refused: a settled
 * paragraph says so while they are in it. A change AI7 was refused there gets the same ways on, whichever path asked.
 */
export function mountAgreedPlaces({ api, bookId, branchId, setStatus, errorMessage, focusEditor }: {
  api: Pick<RendererApi, 'listAgreedPlaces' | 'readAgreement' | 'recordAgreement'>;
  bookId: string; branchId: string;
  setStatus(message: string, tone?: 'busy' | 'success' | 'error'): void;
  errorMessage(error: unknown, fallback: string): string;
  focusEditor(): void;
}): AgreedPlaces {
  const element = document.createElement('section'), known = new Set<string>();
  element.className = 'agreed-places'; element.hidden = true;
  element.setAttribute('aria-label', '已和作者谈定的地方');
  let settled: readonly AgreedPlace[] = [], hintFor: string | null = null;
  const read = async (): Promise<void> => { settled = await api.listAgreedPlaces({ bookId, branchId }); };
  // Without the list nothing is lost: the service refuses on its own, and the next refusal reads it again.
  void read().catch(() => undefined);
  const paragraph = (text: string): HTMLElement => { const node = document.createElement('p'); node.textContent = text; return node; };
  const button = (label: string, action: string, press: () => void): HTMLButtonElement => {
    const node = document.createElement('button');
    node.type = 'button'; node.className = 'btn small quiet'; node.textContent = label; node.dataset['agreedAction'] = action;
    node.addEventListener('click', press);
    return node;
  };
  const show = (kind: 'typed' | 'refused', ...nodes: HTMLElement[]): void => { element.dataset['agreedPlaces'] = kind; element.replaceChildren(...nodes); element.hidden = false; };
  const hide = (): void => { hintFor = null; element.hidden = true; element.replaceChildren(); };

  return {
    element,
    typed(blockId) {
      const place = settled.find(({ ranges }) => ranges.some((range) => range.blockId === blockId));
      if (place === undefined || known.has(blockId) || hintFor === blockId || (!element.hidden && hintFor === null)) return;
      const words = AGREED_PLACES_WORDS.typed(shortened(place.quote));
      show('typed', paragraph(words), button(AGREED_PLACES_WORDS.known, 'known', () => { known.add(blockId); hide(); focusEditor(); }));
      hintFor = blockId;
      setStatus(words);
    },
    moved(blockId) { if (hintFor !== null && hintFor !== blockId) hide(); },
    async ask(refusal) {
      try { await read(); } catch (error) { setStatus(errorMessage(error, '无法读取协商记录，请稍后再试。'), 'error'); refusal.back('closed'); return; }
      // One exchange may have settled several passages; it is asked about once, with every change that met it.
      const hits = [...new Set(settled.map(exchangeOf))].flatMap((key) => {
        const places = settled.filter((place) => exchangeOf(place) === key &&
          refusal.targets.some(({ range }) => place.ranges.some((at) => overlaps(at, range))));
        const ids = [...new Set(refusal.targets.filter(({ range }) => places.some((place) => place.ranges.some((at) => overlaps(at, range)))).map(({ id }) => id))];
        return places.length === 0 ? [] : [{ places, ids, row: document.createElement('div') }];
      });
      if (hits.length === 0) { setStatus(AGREED_PLACES_WORDS.moved, 'error'); refusal.back('closed'); return; }
      const open = new Set(hits), held = new Set(hits.flatMap(({ ids }) => ids)), { skip } = refusal;
      let rest = new Set(refusal.targets.map(({ id }) => id)).size - held.size;
      const skipping = skip === undefined || rest === 0 ? null : button('', 'skip', () => { const ids = [...held]; hide(); skip(ids); });
      const count = (): void => { if (skipping !== null) skipping.textContent = AGREED_PLACES_WORDS.skip(held.size, rest, refusal.skipAct); };
      count();
      const done = (gone: readonly (typeof hits)[number][], outcome: 'kept' | 'reopened'): void => {
        for (const hit of gone) { open.delete(hit); hit.row.remove(); }
        if (open.size > 0) { count(); element.querySelector('button')?.focus(); return; }
        hide();
        refusal.back(outcome);
      };
      for (const hit of hits) {
        hit.row.className = 'agreed-place';
        hit.row.append(paragraph(AGREED_PLACES_WORDS.refused([...new Set(hit.places.map(({ quote }) => shortened(quote)))], hit.ids.length)), agreementAsk(hit.places[0]!.ref, { api, errorMessage,
          keep: async () => {
            await refusal.keep(hit.ids);
            for (const id of hit.ids) held.delete(id);
            setStatus(RULE_NOTE_WORDS.kept, 'success');
            done([...open].filter((other) => other === hit || other.ids.every((id) => !held.has(id))), 'kept');
          },
          reopened: () => {
            void read().catch(() => undefined);
            for (const id of hit.ids) if (held.delete(id)) rest += 1;
            setStatus(RULE_NOTE_WORDS.reopened, 'success');
            done([hit], 'reopened');
          } }));
      }
      const tail = document.createElement('div');
      tail.className = 'button-row';
      tail.append(...(skipping === null ? [] : [skipping]), button(AGREED_PLACES_WORDS.close, 'close', () => { hide(); refusal.back('closed'); }));
      hintFor = null;
      show('refused', ...hits.map(({ row }) => row), tail);
      element.querySelector('button')?.focus();
    },
  };
}
