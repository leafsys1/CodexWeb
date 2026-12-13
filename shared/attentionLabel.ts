export const MAX_ATTENTION_EMOJI_LENGTH = 64;
export const MAX_ATTENTION_TEXT_LENGTH = 24;

export function isAttentionEmoji(value: string): boolean {
  if (!value || value.length > MAX_ATTENTION_EMOJI_LENGTH) return false;
  if (!/\p{Extended_Pictographic}|^\p{Regional_Indicator}{2}$|^[#*0-9]\uFE0F?\u20E3$/u.test(value)) return false;
  if (typeof Intl.Segmenter !== 'function') return true;
  const parts = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value);
  return parts.containing(0)?.segment === value;
}
