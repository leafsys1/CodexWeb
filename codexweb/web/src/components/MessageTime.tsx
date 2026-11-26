import type { MessageStamp } from '../pages/console/messageTimes';
import { formatMessageTime } from '../pages/console/messageTimes';
import { useI18n } from '../i18n';

export function MessageTime({ stamp, label }: { stamp: MessageStamp | null | undefined; label?: string }) {
  const { lang, t } = useI18n();
  if (!stamp) return <span className="message-time" title={t('messageTime.unknownHint')}>{t('messageTime.unknown')}</span>;
  const text = formatMessageTime(lang, stamp.at);
  const title = t(`messageTime.${stamp.kind}`, { zone: new Intl.DateTimeFormat().resolvedOptions().timeZone });
  return <time className="message-time" dateTime={new Date(stamp.at).toISOString()} title={title} aria-label={`${title} · ${text}`}>
    {label ? `${label} ` : ''}{text}
  </time>;
}
