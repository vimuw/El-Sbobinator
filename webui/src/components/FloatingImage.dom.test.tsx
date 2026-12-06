import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { RichTextEditor } from './RichTextEditor';
import { prepareHtmlForClipboardSync } from '../editorImages';
import { normalizePreviewHtmlContent } from '../previewHtml';
import { EDITOR_CONTENT_WIDTH_PX } from '../documentFormatting';

const columnPx = (percent: number) => Math.round(EDITOR_CONTENT_WIDTH_PX * percent / 100);

describe('FloatingImage selection and resize handles', () => {
  beforeAll(() => {
    // JSDOM has no layout hit testing; native browser behavior is covered by the E2E test.
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => null });
  });
  it('offers only inline and wrap and preserves arbitrary wrap coordinates through copy and reopening', async () => {
    let getHtml: (() => string) | undefined;
    const { unmount } = render(<RichTextEditor initialContent={'<p>Prima <span data-editor-image data-layout="wrap" data-position="43" data-offset-y="28" data-width="35"><img src="layout.png" alt="layout test"></span> Dopo</p>'} onEditorReady={fn => { getHtml = fn; }} />);
    const img = await screen.findByAltText('layout test');
    await act(async () => { fireEvent.mouseDown(img); });
    expect((await screen.findByRole('button', { name: 'Wrap' })).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Testo sopra e sotto' })).toBeNull();
    const preview = normalizePreviewHtmlContent(prepareHtmlForClipboardSync(getHtml!()));
    const container = new DOMParser().parseFromString(preview, 'text/html').querySelector<HTMLElement>('[data-editor-image]')!;
    expect(container.dataset.layout).toBe('wrap');
    expect(container.dataset.position).toBe('43');
    expect(container.dataset.offsetY).toBe('28');
    expect(container.querySelector('img')?.getAttribute('width')).toBe(String(columnPx(35)));
    unmount();
    render(<RichTextEditor initialContent={preview} />);
    const reopened = (await screen.findByAltText('layout test')).closest('.editor-image-node') as HTMLElement;
    expect(reopened.dataset.position).toBe('43');
    expect(reopened.dataset.offsetY).toBe('28');
  });

  it('keeps a default inline image between words and switches both modes without changing text', async () => {
    let getHtml: (() => string) | undefined;
    render(<RichTextEditor initialContent={'<p>Prima <img src="legacy.png" alt="legacy layout"> Dopo</p>'} onEditorReady={fn => { getHtml = fn; }} />);
    const image = await screen.findByAltText('legacy layout');
    const container = image.closest('.editor-image-node') as HTMLElement;
    expect(container.dataset.layout).toBe('inline');
    const parsed = () => new DOMParser().parseFromString(getHtml!(), 'text/html');
    expect(parsed().querySelector('p')?.textContent).toBe('Prima  Dopo');
    expect(parsed().querySelector('p > [data-editor-image]')).toBeTruthy();
    await act(async () => { fireEvent.mouseDown(image); });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Wrap' })); });
    expect(container.dataset.layout).toBe('wrap');
    const surface = container.querySelector<HTMLElement>('.editor-image-surface')!;
    surface.style.left = '206px';
    surface.style.top = '28px';
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'In-line' })); });
    expect(container.dataset.layout).toBe('inline');
    expect(surface.style.left).toBe('0px');
    expect(surface.style.top).toBe('0px');
    expect(parsed().querySelector('p')?.textContent).toBe('Prima  Dopo');
  });

  it('clamps invalid imported position and width before rendering and serializing', async () => {
    let getHtml: (() => string) | undefined;
    render(<RichTextEditor initialContent={'<div data-editor-image data-layout="unknown" data-align="unknown" data-position="900" data-width="-900"><img src="invalid.png" alt="invalid layout"></div>'} onEditorReady={fn => { getHtml = fn; }} />);
    const image = await screen.findByAltText('invalid layout');
    expect(image.closest('.editor-image-node')?.getAttribute('data-width')).toBe('20');
    expect(getHtml!()).toContain('data-position="100"');
    expect(getHtml!()).toContain('data-layout="inline"');
  });
  it('preserves stretched image dimensions and resize offsets through copy and reopening', async () => {
    let getHtml: (() => string) | undefined;
    const { unmount } = render(<RichTextEditor initialContent={'<p>Prima <span data-editor-image data-layout="inline" data-width="35" data-aspect-ratio="2.5" data-offset-x="-25" data-offset-y="-30"><img src="stretch.png" alt="Stretched"></span> Dopo</p>'} onEditorReady={fn => { getHtml = fn; }} />);
    const image = await screen.findByAltText('Stretched');
    expect(Number.parseFloat(image.style.aspectRatio)).toBe(2.5);
    const height = String(Math.round(columnPx(35) / 2.5));
    expect(new DOMParser().parseFromString(getHtml!(), 'text/html').querySelector('img')?.getAttribute('height')).toBe(height);
    const html = normalizePreviewHtmlContent(prepareHtmlForClipboardSync(getHtml!()));
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const asset = parsed.querySelector('img')!;
    expect(asset.getAttribute('height')).toBe(height);
    expect(Number.parseFloat(asset.style.aspectRatio)).toBe(2.5);
    expect(parsed.querySelector('[data-editor-image]')?.getAttribute('data-offset-x')).toBe('-25');
    unmount();
    render(<RichTextEditor initialContent={html} />);
    const reopened = await screen.findByAltText('Stretched');
    expect(Number.parseFloat(reopened.style.aspectRatio)).toBe(2.5);
    expect((reopened.closest('.editor-image-node') as HTMLElement).style.top).toBe('-30px');
    expect((reopened.closest('.editor-image-node') as HTMLElement).style.marginLeft).toBe('-25px');
  });
  it.each(['inline', 'wrap'])('preserves oversized %s images through saved HTML, copy and reopening', async layout => {
    let getHtml: (() => string) | undefined;
    const { unmount } = render(<RichTextEditor initialContent={`<p><span data-editor-image data-layout="${layout}" data-width="125.5" data-aspect-ratio="2" data-offset-x="-180"><img src="oversized.png" alt="Oversized"></span> Dopo</p>`} onEditorReady={fn => { getHtml = fn; }} />);
    const anchor = (await screen.findByAltText('Oversized')).closest('.editor-image-node') as HTMLElement;
    expect(anchor.dataset.width).toBe('125.5');
    expect(anchor.style.maxWidth).toBe('none');
    const saved = getHtml!();
    expect(saved).toContain('data-width="125.5"');
    const html = normalizePreviewHtmlContent(prepareHtmlForClipboardSync(saved));
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const width = columnPx(125.5);
    expect(width).toBeGreaterThan(EDITOR_CONTENT_WIDTH_PX);
    expect(parsed.querySelector('img')!.getAttribute('width')).toBe(String(width));
    expect(parsed.querySelector('img')!.getAttribute('height')).toBe(String(Math.round(width / 2)));
    const previewWithoutWidth = normalizePreviewHtmlContent(saved.replace(/ width="\d+"/, ''));
    expect(new DOMParser().parseFromString(previewWithoutWidth, 'text/html').querySelector('img')!.getAttribute('width')).toBe(String(width));
    unmount();
    render(<RichTextEditor initialContent={html} />);
    const reopened = (await screen.findByAltText('Oversized')).closest('.editor-image-node') as HTMLElement;
    expect(reopened.dataset.width).toBe('125.5');
    expect(reopened.dataset.offsetX).toBe('-180');
    expect(reopened.dataset.aspectRatio).toBe('2');
  });
  it.each([
    '<div data-editor-image="true" data-width="56"><img src="caption.png" alt="caption test"><figcaption class="editor-image-caption">Figura 1: schema &amp; formula</figcaption></div>',
    '<div data-editor-image="true" data-width="56" data-caption="Figura 1: schema &amp; formula"><img src="caption.png" alt="caption test"></div>',
  ])('preserves an imported caption when the editor serializes %s', async htmlContent => {
    let getHtml: (() => string) | undefined;
    render(<RichTextEditor initialContent={htmlContent} onEditorReady={fn => { getHtml = fn; }} />);

    await screen.findByAltText('caption test');
    const serialized = new DOMParser().parseFromString(getHtml!(), 'text/html');
    const image = serialized.querySelector('[data-editor-image]');
    expect(image?.getAttribute('data-caption')).toBe('Figura 1: schema & formula');
    expect(image?.querySelector('.editor-image-caption')?.textContent).toBe('Figura 1: schema & formula');
  });

  it('keeps images in table cells inline, as Docs does, on load and after later edits', async () => {
    let getHtml: (() => string) | undefined;
    const wrap = (alt: string) => `<span data-editor-image data-layout="wrap" data-position="80" data-offset-x="14" data-offset-y="-9" data-width="35"><img src="${alt}.png" alt="${alt}"></span>`;
    render(<RichTextEditor initialContent={`<table><tr><td><p>A ${wrap('cella')}</p></td><td><p>B</p></td></tr></table><p>Fuori ${wrap('fuori')}</p>`} onEditorReady={fn => { getHtml = fn; }} />);
    const inCell = (await screen.findByAltText('cella')).closest('.editor-image-node') as HTMLElement;
    expect(inCell.dataset).toMatchObject({ layout: 'inline', offsetX: '0', offsetY: '0' });
    expect((await screen.findByAltText('fuori')).closest<HTMLElement>('.editor-image-node')!.dataset.layout).toBe('wrap');
    await act(async () => { fireEvent.mouseDown(await screen.findByAltText('cella')); });
    const wrapButton = await screen.findByRole('button', { name: 'Wrap' });
    expect(wrapButton).toHaveProperty('disabled', true);
    expect(wrapButton.getAttribute('title')).toContain('Google Docs');

    // Content that reaches a cell later, such as a paste, is normalized too.
    const editor = (document.querySelector('.tiptap-editor') as HTMLElement & { editor: import('@tiptap/core').Editor }).editor;
    let cellText = 0;
    editor.state.doc.descendants((node, pos) => { if (node.isText && node.text === 'B') cellText = pos; });
    await act(async () => { editor.commands.insertContentAt(cellText, { type: 'floatingImage', attrs: { src: 'incollata.png', alt: 'incollata', layout: 'wrap', offsetX: 12, offsetY: 5 } }); });
    const pasted = (await screen.findByAltText('incollata')).closest('.editor-image-node') as HTMLElement;
    expect(pasted.dataset).toMatchObject({ layout: 'inline', offsetX: '0', offsetY: '0' });
    const saved = new DOMParser().parseFromString(getHtml!(), 'text/html');
    expect(Array.from(saved.querySelectorAll('td [data-editor-image]'), image => image.getAttribute('data-layout'))).toEqual(['inline', 'inline']);
    expect(saved.querySelector('p:not(td p) [data-editor-image]')?.getAttribute('data-layout')).toBe('wrap');
  });

  it('selects image node on mousedown and renders selection handles', async () => {
    const htmlContent = '<div data-editor-image="true" data-width="56"><img src="test.png" alt="test image" /></div>';
    render(<RichTextEditor initialContent={htmlContent} />);

    const imgEl = await screen.findByAltText('test image');
    expect(imgEl).toBeTruthy();

    const imageContainer = imgEl.closest('.editor-image-node');
    expect(imageContainer).toBeTruthy();

    act(() => {
      fireEvent.mouseDown(imgEl);
    });

    await waitFor(() => expect(imageContainer?.classList.contains('is-selected')).toBe(true));
    const handlesContainer = imageContainer?.querySelector('.editor-image-resize-handles');
    expect(handlesContainer).toBeTruthy();
    expect(handlesContainer?.querySelectorAll('.editor-image-resize-handle')).toHaveLength(8);
  });

  it('selects image node on pointerDown as fallback', async () => {
    const htmlContent = '<div data-editor-image="true" data-width="56"><img src="test2.png" alt="test image 2" /></div>';
    render(<RichTextEditor initialContent={htmlContent} />);

    const imgEl = await screen.findByAltText('test image 2');
    const imageContainer = imgEl.closest('.editor-image-node');

    act(() => {
      fireEvent.pointerDown(imgEl);
    });

    await waitFor(() => expect(imageContainer?.classList.contains('is-selected')).toBe(true));
  });

  it('keeps a touch on the selected wrap image for the move gesture, not page scrolling', async () => {
    // On tablets the browser claimed the finger for scrolling, sent pointercancel and the
    // moved image sprang back. Only the selected image opts out, so swipes still scroll.
    const css = readFileSync(resolve(import.meta.dirname, 'FloatingImage.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const touchNone = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)]
      .filter(([, , body]) => /touch-action:\s*none/.test(body))
      .map(([, selector]) => selector.trim());
    const blocksTouch = (element: Element) => touchNone.some(selector => element.matches(selector));
    render(<RichTextEditor initialContent={'<p>Uno <span data-editor-image data-layout="wrap" data-width="30"><img src="a.png" alt="prima"></span></p><p>Due <span data-editor-image data-layout="wrap" data-width="30"><img src="b.png" alt="seconda"></span></p>'} />);
    const first = await screen.findByAltText('prima');
    const second = await screen.findByAltText('seconda');
    const surface = (img: HTMLElement) => img.closest('.editor-image-surface')!;
    expect(blocksTouch(surface(first))).toBe(false);
    await act(async () => { fireEvent.mouseDown(first); });
    await waitFor(() => expect(first.closest('.editor-image-node')?.classList.contains('is-selected')).toBe(true));
    expect(blocksTouch(surface(first))).toBe(true);
    expect(blocksTouch(surface(second))).toBe(false);
  });

  it('calculates clipboard image pixel width from percentage', async () => {
    let getHtmlFn: (() => string) | undefined;
    const htmlContent = '<div data-editor-image="true" data-width="35"><img src="test3.png" alt="test image 3" /></div>';

    render(<RichTextEditor initialContent={htmlContent} onEditorReady={fn => { getHtmlFn = fn; }} />);

    await screen.findByAltText('test image 3');
    expect(getHtmlFn).toBeDefined();
    const serializedHtml = getHtmlFn!();
    const width = columnPx(35);
    expect(serializedHtml).toContain(`width="${width}"`);
    expect(serializedHtml).toContain('data-width="35"');
    expect(serializedHtml).toMatch(new RegExp(`width:\\s*${width}px`));
  });

  it('parses pixel width attribute when data-width is absent', async () => {
    let getHtmlFn: (() => string) | undefined;
    const halfColumn = columnPx(50);
    const htmlContent = `<img src="test4.png" alt="test image 4" width="${halfColumn}" />`;

    render(<RichTextEditor initialContent={htmlContent} onEditorReady={fn => { getHtmlFn = fn; }} />);

    await screen.findByAltText('test image 4');
    expect(getHtmlFn).toBeDefined();
    const serializedHtml = getHtmlFn!();
    expect(serializedHtml).toContain('data-width="50"');
    expect(serializedHtml).toContain(`width="${halfColumn}"`);
  });
});
