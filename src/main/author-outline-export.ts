import {
  AUTHOR_OUTLINE_FILE_NAME, type ChooseAuthorOutlineInput, type DeliveryDraftApi, type OutlineReceipt,
} from '../shared/protocol/delivery-drafts.js';

/** Called within main's serialized, sender-checked effect. The native choice is the only approval. */
export async function chooseAuthorOutlineExport(input: ChooseAuthorOutlineInput, context: {
  requireCurrentBook(bookId: string): void;
  chooseExportDestination(name: string, format: 'docx'): Promise<string | undefined>;
  exportAuthorOutline(input: ChooseAuthorOutlineInput, destination: string): Promise<OutlineReceipt>;
}): ReturnType<DeliveryDraftApi['chooseAuthorOutlineExport']> {
  context.requireCurrentBook(input.ref.key.bookId);
  const destination = await context.chooseExportDestination(AUTHOR_OUTLINE_FILE_NAME, 'docx');
  if (destination === undefined) return { outcome: 'cancelled' };
  context.requireCurrentBook(input.ref.key.bookId);
  const receipt = await context.exportAuthorOutline(input, destination);
  context.requireCurrentBook(input.ref.key.bookId);
  return receipt;
}
