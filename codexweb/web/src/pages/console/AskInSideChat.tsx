import { useEffect, useState, type RefObject } from 'react';
import { copyToClipboard, findCopyableMessageText } from '../../clipboard';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';

export function AskInSideChat({ transcript, onAsk }: {
  transcript: RefObject<HTMLDivElement | null>;
  onAsk: (quote: string) => void;
}) {
  const { t } = useI18n();
  const [quote, setQuote] = useState('');
  const [wholeText, setWholeText] = useState<string | null>(null);
  const [copiedWhole, setCopiedWhole] = useState(false);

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

  if (!quote && !copiedWhole) return null;
  return (
    <div className="ask-in-side-chat selection-action-bar" role="toolbar" aria-label={t('common.copy')}>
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
      {quote ? (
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
