import { formatBookLexile } from '@/data/rulesAndMilestones';
import type {
  BookCloudAudioMeta,
  BookCloudPdfMeta,
  BookItem,
  CustomTopicDef,
  LanguageAbilitySnapshot,
} from '@/types/lexiscope';
import { BookDetailContent } from './BookDetailContent';
import { NativeDialog } from '@/shared/components/NativeDialog';

interface BookDetailDialogProps {
  book: BookItem | null;
  customTopics?: CustomTopicDef[];
  ability?: LanguageAbilitySnapshot;
  isLoggedIn?: boolean;
  knownSeries?: string[];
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
  onUpdateBookCloudMedia?: (
    bookId: string,
    patch: { cloudPdf?: BookCloudPdfMeta | null; cloudAudio?: BookCloudAudioMeta | null }
  ) => void;
  onApplyAiMeta?: (bookId: string, patch: Partial<BookItem>) => void;
  onNotify?: (msg: string) => void;
  onOpenFullEdit: (book: BookItem) => void;
}

export function BookDetailDialog({
  book,
  customTopics = [],
  ability,
  isLoggedIn = false,
  knownSeries = [],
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
  onUpdateBookCloudMedia,
  onApplyAiMeta,
  onNotify,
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
          isLoggedIn={isLoggedIn}
          knownSeries={knownSeries}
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
          onUpdateBookCloudMedia={onUpdateBookCloudMedia}
          onApplyAiMeta={onApplyAiMeta}
          onNotify={onNotify}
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
