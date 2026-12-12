import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';

const DEFAULT_HIGHLIGHT_COLOR = '#fef08a';
const HIGHLIGHT_COLOR_KEY = 'el_sbobinator_last_highlight_color';

export const getLastHighlightColor = (): string => {
  try {
    return localStorage.getItem(HIGHLIGHT_COLOR_KEY) || DEFAULT_HIGHLIGHT_COLOR;
  } catch {
    return DEFAULT_HIGHLIGHT_COLOR;
  }
};

export const setLastHighlightColor = (color: string): void => {
  if (!color || color === '#ffffff') return;
  try {
    localStorage.setItem(HIGHLIGHT_COLOR_KEY, color);
  } catch {
    // Ignore storage quota / restriction errors
  }
};

/**
 * Calculates the exact word range (excluding trailing/leading spaces) at a given document position on double click.
 */
export const getWordRangeAtPos = (
  view: Pick<EditorView, 'state'> | { state: { doc: ProseMirrorNode } },
  pos: number,
): { from: number; to: number } | null => {
  const $pos = view.state.doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;

  const parent = $pos.parent;
  const parentStart = $pos.start();

  let fullText = '';
  const posMap: number[] = [];

  parent.forEach((child: ProseMirrorNode, offset: number) => {
    const childDocPos = parentStart + offset;
    if (child.isText && child.text) {
      for (let i = 0; i < child.text.length; i++) {
        posMap.push(childDocPos + i);
        fullText += child.text[i];
      }
    } else {
      for (let i = 0; i < child.nodeSize; i++) {
        posMap.push(childDocPos + i);
        fullText += ' ';
      }
    }
  });

  if (!fullText.length || posMap.length === 0) return null;

  let charIdx = pos - parentStart;
  if (charIdx < 0) charIdx = 0;
  if (charIdx >= fullText.length) charIdx = fullText.length - 1;

  const isWordChar = (ch: string) => /[\p{L}\p{N}_]/u.test(ch);

  if (!isWordChar(fullText[charIdx])) {
    if (charIdx > 0 && isWordChar(fullText[charIdx - 1])) {
      charIdx = charIdx - 1;
    } else {
      return null;
    }
  }

  let startIdx = charIdx;
  while (startIdx > 0 && isWordChar(fullText[startIdx - 1])) {
    startIdx--;
  }

  let endIdx = charIdx;
  while (endIdx < fullText.length - 1 && isWordChar(fullText[endIdx + 1])) {
    endIdx++;
  }

  const fromDocPos = posMap[startIdx];
  const toDocPos = posMap[endIdx] + 1;

  return { from: fromDocPos, to: toDocPos };
};

// The page's scroll positions left by scrollKeepingTextStill, until its scroll event is out.
const textStillScrollTops = new WeakMap<Element, number>();

/**
 * Scrolls the page by `delta` to keep its text still on screen while something above it shows or
 * goes (the phone toolbar). The text does not move, so the menus that close when the page scrolls
 * skip the scroll event this produces (isTextStillScroll): one opened from the header or the text
 * stays open. The event comes out before the next frame's callbacks; a second frame is a margin.
 */
export const scrollKeepingTextStill = (page: HTMLElement, delta: number): void => {
  page.scrollTop += delta;
  // Read back: the page's new size may have clamped it, in the same scroll event.
  const top = page.scrollTop;
  textStillScrollTops.set(page, top);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (textStillScrollTops.get(page) === top) textStillScrollTops.delete(page);
  }));
};

/** True for the scroll event of scrollKeepingTextStill, unless the reader has scrolled since. */
export const isTextStillScroll = (event: Event): boolean => {
  const target = event.target;
  return target instanceof Element && textStillScrollTops.get(target) === target.scrollTop;
};

/**
 * Returns true when a capture-phase scroll event originates from the window,
 * document, a scroll container wrapping the editor, or a scrollable element
 * inside the editor (ignoring unrelated background panes behind an overlay).
 * The page scrolling to keep its text still (scrollKeepingTextStill) does not count.
 */
export const isEditorScrollEvent = (event: Event, editorDom: unknown): boolean => {
  if (isTextStillScroll(event)) return false;
  const target = event.target;
  if (target === window || target === document) return true;
  if (!(target instanceof Node) || !(editorDom instanceof Node)) return false;
  return target.contains(editorDom) || editorDom.contains(target);
};
