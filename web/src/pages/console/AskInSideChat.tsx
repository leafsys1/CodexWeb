import { useEffect, useState, type RefObject } from 'react';
import { useI18n } from '../../i18n';
import { Icon } from '../../icons';

export function AskInSideChat({ transcript, onAsk }: {
  transcript: RefObject<HTMLDivElement | null>;
  onAsk: (quote: string) => void;
}) {
  const { t } = useI18n();
  const [quote, setQuote] = useState('');
  useEffect(() => {
    const readSelection = () => {
      const selection = document.getSelection();
      const root = transcript.current;
      const inside = selection && !selection.isCollapsed && root?.contains(selection.anchorNode) && root.contains(selection.focusNode);
      setQuote(inside ? selection.toString().trim() : '');
    };
    document.addEventListener('selectionchange', readSelection);
    return () => document.removeEventListener('selectionchange', readSelection);
  }, [transcript]);
  if (!quote) return null;
  return (
    <button type="button" className="btn small ask-in-side-chat" onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        onAsk(quote);
        document.getSelection()?.removeAllRanges();
      }}>
      <Icon name="message" size={15} /> {t('sideChat.askSelection')}
    </button>
  );
}
