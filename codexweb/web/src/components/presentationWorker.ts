import { parse, slideToSvgFile, type Presentation } from '@web-ppt/core';

export type PresentationRequest = { type: 'open'; bytes: Uint8Array } | { type: 'render'; index: number };
export type PresentationReply =
  | { type: 'ready'; slides: number; width: number; height: number }
  | { type: 'slide'; index: number; svg: string }
  | { type: 'error'; index?: number };

let deck: Presentation | undefined;
const resources = new Map<string, Blob>();
const createObjectURL = URL.createObjectURL.bind(URL);
const revokeObjectURL = URL.revokeObjectURL.bind(URL);

// Inline only the local media that the parser extracted from this document.
// The SVG exporter also accepts remote URL resources, so keep its worker offline.
URL.createObjectURL = blob => {
  const url = createObjectURL(blob);
  if (blob instanceof Blob) resources.set(url, blob);
  return url;
};
URL.revokeObjectURL = url => {
  resources.delete(url);
  revokeObjectURL(url);
};
globalThis.fetch = async input => {
  const url = input instanceof Request ? input.url : String(input);
  const resource = resources.get(url);
  if (!resource) throw new TypeError('Presentation resource is not embedded');
  return new Response(resource, { headers: { 'Content-Type': resource.type } });
};

function send(reply: PresentationReply) {
  self.postMessage(reply);
}

self.addEventListener('message', async (event: MessageEvent<PresentationRequest>) => {
  const request = event.data;
  try {
    if (request.type === 'open') {
      deck?.dispose?.();
      deck = await parse(request.bytes, { zip: { maxEntries: 5000, maxEntryBytes: 32 * 1024 * 1024, maxTotalBytes: 160 * 1024 * 1024 } });
      if (!deck.slides.length || deck.slides.length > 1000 || !Number.isFinite(deck.width) || !Number.isFinite(deck.height) || deck.width <= 0 || deck.height <= 0) {
        throw new Error('No slides to display');
      }
      send({ type: 'ready', slides: deck.slides.length, width: deck.width, height: deck.height });
      return;
    }
    const slide = deck?.slides[request.index];
    if (!deck || !slide) throw new Error('Slide unavailable');
    const svg = await slideToSvgFile(deck, slide);
    if (svg.length > 24 * 1024 * 1024) throw new Error('Slide too large');
    send({ type: 'slide', index: request.index, svg });
  } catch {
    send({ type: 'error', index: request.type === 'render' ? request.index : undefined });
  }
});
