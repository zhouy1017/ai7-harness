import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { EditorialStore } from '../../src/service/store.js';
import { createLibraryScreen } from '../../src/renderer/library-screen.js';
import { ADMITTED_BASELINE_DOCX, composeManuscriptDocx } from '../support/composed-fixture.js';
import { createSeededServiceTestRoots } from '../support/seeded-roots.js';
import { installMiniDom, miniDocument, MiniElement } from '../support/mini-dom.js';

// Exercise the renderer's actual choice of window and receipt with the projections issued by the store.
it.each(['new-book', 'first-manuscript'] as const)('opens the first block and exact import record after %s, then resumes the saved block', async (target) => {
  const roots = await createSeededServiceTestRoots();
  let store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
  const restore = installMiniDom();
  try {
    const title = '导入落点';
    const path = join(roots.inputRoot, 'landing.docx');
    await composeManuscriptDocx(path, { source: ADMITTED_BASELINE_DOCX, startBlock: 1, blocks: 8, title });
    const empty = store.prepareBookCreation('已建空书', null);
    const bookId = store.commitBookCreation({ ...empty.proposed, reviewDigest: empty.reviewDigest }).overview.book.bookId;
    expect(store.getBookOverview(bookId).manuscriptAnchor).toBeNull();
    const staged = await store.stageSelectedManuscript(randomUUID(), path);
    const review = store.prepareNewBookReview(staged.draftId, staged.draftVersion, target === 'new-book'
      ? { kind: target, choiceId: 'new-book', confirmedTitle: title }
      : { kind: 'existing-book', bookId, relationship: target }, false);
    const request = { draftId: staged.draftId, expectedDraftVersion: review.draftVersion, reviewDigest: review.reviewDigest!, commitId: randomUUID() };
    await expect(store.commitNewBookImport({ ...request, expectedDraftVersion: review.draftVersion - 1 }))
      .rejects.toMatchObject({ code: 'DRAFT_VERSION_CHANGED' });
    expect(store.listBooks(null).items).toHaveLength(1);
    expect(store.getBookOverview(bookId).manuscriptAnchor).toBeNull();
    const committed = await store.commitNewBookImport(request);
    expect(committed.bookId === bookId).toBe(target === 'first-manuscript');
    const { manuscriptId, branchId } = committed;
    const start = store.getManuscriptWindowAt(manuscriptId, branchId, { kind: 'start' });
    const visits: string[] = [];
    const records: string[] = [];
    const screen = new MiniElement('main');
    miniDocument.body.append(screen);
    Object.defineProperty(document, 'documentElement', { configurable: true, value: new MiniElement('html') });
    const options: Partial<Parameters<typeof createLibraryScreen>[0]> = {
      screen: screen as unknown as HTMLElement,
      element(tag, className, text) {
        const node = document.createElement(tag);
        node.className = className ?? '';
        node.textContent = text ?? '';
        return node;
      },
      button(label, _style, activate) {
        const node = document.createElement('button');
        node.textContent = label;
        node.addEventListener('click', activate);
        return node;
      },
      recordPresentation(record) {
        if (record.kind !== 'import-record' || record.resultingRevisionId !== committed.revisionId ||
            record.bookId !== committed.bookId || record.manuscriptId !== manuscriptId) throw new Error('wrong import record');
        records.push(record.importRecordId);
        return document.createElement('section');
      },
      renderImportedManuscript(window, result) {
        expect(window.bookId).toBe(committed.bookId);
        expect(window.revisionId).toBe(committed.revisionId);
        expect(window.previousCursor).toBeNull();
        expect(window.blocks[0]!.blockId).toBe(start.blocks[0]!.blockId);
        visits.push(result.commitId);
        const notice = library.importLandingSection(result);
        screen.replaceChildren(notice as unknown as MiniElement);
        expect(notice.dataset['importCommitId']).toBe(request.commitId);
        screen.querySelectorAll('button').find((node) => node.textContent === '查看导入记录')!.click();
      },
      acknowledgeCompletionAfterPaint: async () => false, // no visible window here, leave the receipt pending
    };
    const library = createLibraryScreen(options as Parameters<typeof createLibraryScreen>[0]);
    library.renderImported(committed);
    const restart = async () => {
      store.markCleanShutdown();
      store.close();
      store = await EditorialStore.open(roots.dataRoot, roots.codeRoot);
    };
    await restart();
    const recovered = await store.getImportStartup();
    if (recovered.state !== 'committed-recovered' || !('firstWindow' in recovered.result)) throw new Error('missing first import');
    library.renderImported(recovered.result);
    expect(visits).toEqual([request.commitId, request.commitId]);
    expect(records).toEqual([committed.importRecordId, committed.importRecordId]);
    await store.acknowledgeImportCompletion(request.commitId);
    const later = start.blocks[3]!.blockId;
    store.recordManuscriptEntryPosition(manuscriptId, branchId, later, 0);
    await restart();
    expect((await store.getImportStartup()).state).toBe('none');
    const anchor = store.getBookOverview(committed.bookId).manuscriptAnchor!;
    expect(anchor.entry?.blockId).toBe(later);
    expect(store.getManuscriptWindowAt(anchor.manuscriptId, anchor.branchId, { kind: 'block', blockId: later }).focusBlockId).toBe(later);
  } finally {
    Reflect.deleteProperty(document, 'documentElement');
    restore();
    store.close();
    await roots.dispose();
  }
});
