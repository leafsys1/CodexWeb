import { useEffect, useState, type RefObject } from 'react';
import { copyToClipboard, findCopyableMessageText } from '../../clipboard';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';
import { addHighlight } from '../../readingKnowledge';

export interface HighlightContext {
  sessionKey: string;
  app: 'codex' | 'agy';
  sessionId: string;
  sessionTitle: string;
}

export function AskInSideChat({ transcript, onAsk, highlightContext }: {
  transcript: RefObject<HTMLDivElement | null>;
  onAsk?: (quote: string) => void;
  highlightContext?: HighlightContext;
}) {
  const { t } = useI18n();
  const [quote, setQuote] = useState('');
  const [wholeText, setWholeText] = useState<string | null>(null);
  const [copiedWhole, setCopiedWhole] = useState(false);
  const [highlighted, setHighlighted] = useState(false);

  useEffect(() => {
    const readSelection = () => {
      const selection = document.getSelection();
      const root = transcript.current;
      const inside = selection && !selection.isCollapsed && root?.contains(selection.anchorNode) && root.contains(selection.focusNode);
      if (inside) {
        setQuote(selection.toString().trim());
        setWholeText(findCopyableMessageText(selection.anchorNode) ?? findCopyableMessageText(selection.focusNode));
      } else {
        setQuote('');
        setWholeText(null);
      }
    };
    document.addEventListener('selectionchange', readSelection);
    return () => document.removeEventListener('selectionchange', readSelection);
  }, [transcript]);

  if (!quote && !copiedWhole && !highlighted) return null;
  return (
    <div className="ask-in-side-chat selection-action-bar" role="toolbar" aria-label={t('common.copy')}>
      {highlightContext && (quote || highlighted) ? (
        <button
          type="button"
          className={`btn small${highlighted ? ' copied' : ''}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (!quote) return;
            const created = addHighlight({ ...highlightContext, text: quote });
            if (!created) return;
            setHighlighted(true);
            document.getSelection()?.removeAllRanges();
            window.setTimeout(() => setHighlighted(false), 1400);
          }}
        >
          <Icon name={highlighted ? 'check' : 'highlighter'} size={15} />
          <span>{t(highlighted ? 'reading.highlighted' : 'reading.highlight')}</span>
        </button>
      ) : null}
      {wholeText || copiedWhole ? (
        <button
          type="button"
          className={`btn small${copiedWhole ? ' copied' : ''}`}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (!wholeText) return;
            void copyToClipboard(wholeText).then((ok) => {
              if (!ok) return;
              setCopiedWhole(true);
              document.getSelection()?.removeAllRanges();
              window.setTimeout(() => setCopiedWhole(false), 1400);
            });
          }}
        >
          <Icon name={copiedWhole ? 'check' : 'copy'} size={15} />
          <span>{t(copiedWhole ? 'common.copied' : 'common.copyWhole')}</span>
        </button>
      ) : null}
      {quote && onAsk ? (
        <button
          type="button"
          className="btn small"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onAsk(quote);
            document.getSelection()?.removeAllRanges();
          }}
        >
          <Icon name="message" size={15} />
          <span>{t('sideChat.askSelection')}</span>
        </button>
      ) : null}
    </div>
  );
}
