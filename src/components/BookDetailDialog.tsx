import { formatBookLexile } from '../data/rulesAndMilestones';
import type { BookItem, CustomTopicDef, LanguageAbilitySnapshot } from '../types/lexiscope';
import { BookDetailContent } from './BookDetailContent';
import { NativeDialog } from './NativeDialog';

interface BookDetailDialogProps {
  book: BookItem | null;
  customTopics?: CustomTopicDef[];
  ability?: LanguageAbilitySnapshot;
  onClose: () => void;
  onStartReading: (bookId: string) => void;
  onOpenReader: (bookId: string) => void;
  onDecrementCompleted: (bookId: string) => void;
  onRevertDone: (bookId: string, targetStatus: 'reading' | 'want') => void;
  onReturnToWant: (bookId: string) => void;
  onCancelReread: (bookId: string) => void;
  onMarkDone: (bookId: string, note?: string) => void;
  onDropBook: (bookId: string) => void;
  onToggleAcquired: (bookId: string) => void;
  onUpdateNote: (bookId: string, note: string) => void;
  onOpenFullEdit: (book: BookItem) => void;
}

export function BookDetailDialog({
  book,
  customTopics = [],
  ability,
  onClose,
  onStartReading,
  onOpenReader,
  onDecrementCompleted,
  onRevertDone,
  onReturnToWant,
  onCancelReread,
  onMarkDone,
  onDropBook,
  onToggleAcquired,
  onUpdateNote,
  onOpenFullEdit,
}: BookDetailDialogProps) {
  return (
    <NativeDialog
      open={Boolean(book)}
      onClose={onClose}
      title={book?.title ?? '书籍详情'}
      subtitle={book ? `${book.series} · ${formatBookLexile(book)}` : undefined}
    >
      {book && (
        <BookDetailContent
          book={book}
          customTopics={customTopics}
          ability={ability}
          hideTitle
          onStartReading={onStartReading}
          onOpenReader={onOpenReader}
          onDecrementCompleted={onDecrementCompleted}
          onRevertDone={onRevertDone}
          onReturnToWant={onReturnToWant}
          onCancelReread={onCancelReread}
          onMarkDone={onMarkDone}
          onDropBook={onDropBook}
          onToggleAcquired={onToggleAcquired}
          onUpdateNote={onUpdateNote}
          onOpenFullEdit={(b) => {
            onClose();
            onOpenFullEdit(b);
          }}
          onAfterAction={onClose}
        />
      )}
    </NativeDialog>
  );
}
