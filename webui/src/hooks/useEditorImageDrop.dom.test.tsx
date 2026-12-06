import { describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import type { Editor as TiptapEditor } from '@tiptap/core';
import type { EditorView } from '@tiptap/pm/view';
import { useEditorImageDrop } from './useEditorImageDrop';
import * as editorImages from '../editorImages';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { FloatingImage } from '../components/FloatingImage';

describe('useEditorImageDrop Hook', () => {
  it('uses only the visible image surface for the inline drag ghost and preserves its grab offset', async () => {
    const editor = new Editor({ extensions: [StarterKit, FloatingImage], content: '<p>A<img src="drag.png">B</p>' });
    const original = editor.getJSON();
    const { result } = renderHook(() => useEditorImageDrop({ editorRef: { current: editor } }));
    const anchor = document.createElement('span');
    anchor.className = 'editor-image-node';
    anchor.innerHTML = '<span class="editor-image-surface" style="left:206px;top:28px"><img src="drag.png"><span class="editor-image-resize-handles"></span><div class="editor-image-toolbar">Toolbar</div></span>';
    const surface = anchor.querySelector<HTMLElement>('.editor-image-surface')!;
    vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({ left: 100, top: 200, width: 222, height: 148 } as DOMRect);
    vi.spyOn(editor.view, 'posAtDOM').mockReturnValue(2);
    const setDragImage = vi.fn();
    expect(result.current.handleDragStart(editor.view, { target: anchor.querySelector('img'), clientX: 125, clientY: 230, dataTransfer: { setDragImage } } as unknown as DragEvent)).toBe(false);
    expect(setDragImage).toHaveBeenCalledWith(expect.any(HTMLElement), 25, 30);
    const ghost = setDragImage.mock.calls[0][0] as HTMLElement;
    expect(ghost.style.width).toBe('222px');
    expect(ghost.querySelector('img')?.getAttribute('src')).toBe('drag.png');
    expect(ghost.querySelector('.editor-image-resize-handles, .editor-image-toolbar')).toBeNull();
    expect(ghost.querySelector<HTMLElement>('.editor-image-surface')?.style.left).toBe('0px');
    expect(editor.getJSON()).toEqual(original);
    await waitFor(() => expect(ghost.isConnected).toBe(false));
    editor.destroy();
  });
  it('lets ProseMirror start a text drag whose native target is a text node', () => {
    // Chrome targets a text-selection dragstart at the Text node itself, which
    // has no closest(): throwing there skipped ProseMirror's own drag setup, so
    // the drop pasted a copy and left the original text in place.
    const handlers: { dragstart?: (view: EditorView, event: DragEvent) => boolean } = {};
    const editor = new Editor({
      extensions: [StarterKit, FloatingImage],
      content: '<p>Prima frase da spostare</p><p>Seconda</p>',
      editorProps: { handleDOMEvents: { dragstart: (view, event) => handlers.dragstart?.(view, event) ?? false } },
    });
    const original = editor.getJSON();
    const { result } = renderHook(() => useEditorImageDrop({ editorRef: { current: editor } }));
    handlers.dragstart = result.current.handleDragStart;
    editor.commands.setTextSelection({ from: 1, to: 6 });
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 3, inside: 0 });
    const text = editor.view.dom.querySelector('p')!.firstChild!;
    expect(text.nodeType).toBe(Node.TEXT_NODE);
    const data = new Map<string, string>();
    const event = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.assign(event, { clientX: 0, clientY: 0, dataTransfer: {
      files: [], effectAllowed: 'none', clearData: () => data.clear(), setData: (type: string, value: string) => data.set(type, value),
    } });
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => { errors.push(e.error); e.preventDefault(); };
    window.addEventListener('error', onError);
    try {
      text.dispatchEvent(event);
    } finally {
      window.removeEventListener('error', onError);
    }
    expect(errors).toEqual([]);
    expect(editor.view.dragging?.slice.content.textBetween(0, editor.view.dragging.slice.content.size)).toBe('Prima');
    expect(data.get('text/plain')).toBe('Prima');
    expect(editor.getJSON()).toEqual(original);
    editor.view.dragging = null;
    editor.destroy();
  });
  it('leaves a drag start without a DOM node target to ProseMirror', () => {
    const editor = new Editor({ extensions: [StarterKit, FloatingImage], content: '<p>Testo</p>' });
    const { result } = renderHook(() => useEditorImageDrop({ editorRef: { current: editor } }));
    const event = { target: null, preventDefault: vi.fn() } as unknown as DragEvent;
    expect(result.current.handleDragStart(editor.view, event)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    editor.destroy();
  });
  it('blocks native wrapping-image drag and leaves unrelated native drops to the editor', () => {
    const editor = new Editor({ extensions: [StarterKit, FloatingImage], content: '<p><span data-editor-image data-layout="wrap"><img src="drag.png"></span>Testo che segue</p>' });
    const original = editor.getJSON();
    const { result } = renderHook(() => useEditorImageDrop({ editorRef: { current: editor } }));
    const container = document.createElement('span'); container.className = 'editor-image-node';
    const image = document.createElement('img'); container.appendChild(image);
    vi.spyOn(editor.view, 'posAtDOM').mockReturnValue(1);
    const event = { target: image, preventDefault: vi.fn() } as unknown as DragEvent;
    expect(result.current.handleDragStart(editor.view, event)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
    editor.commands.setNodeSelection(1);
    const drop = { dataTransfer: { files: [] }, preventDefault: vi.fn() } as unknown as DragEvent;
    expect(result.current.handleDrop(editor.view, drop)).toBe(false);
    expect(drop.preventDefault).not.toHaveBeenCalled();
    expect(editor.getJSON()).toEqual(original);
    editor.destroy();
  });
  it('drags an inline image into another paragraph without losing either paragraph and can undo', () => {
    const editor = new Editor({ extensions: [StarterKit, FloatingImage], content: '<p>A<span data-editor-image><img src="drag.png"></span>B</p><p>CD</p>' });
    const { result } = renderHook(() => useEditorImageDrop({ editorRef: { current: editor } }));
    const original = editor.getJSON();
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 7, inside: 5 });
    editor.commands.setNodeSelection(2);
    editor.view.dragging = { slice: editor.state.selection.content(), move: true };
    result.current.handleDrop(editor.view, { dataTransfer: { files: [] }, clientX: 0, clientY: 0, preventDefault: vi.fn() } as unknown as DragEvent);
    expect(editor.getJSON().content?.[0].content).toEqual([{ type: 'text', text: 'AB' }]);
    expect(editor.getJSON().content?.[1].content?.map(n => n.type)).toEqual(['text', 'floatingImage', 'text']);
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(original);
    editor.destroy();
  });
  it('forgets a cancelled inline drag so a later external text drop stays native', () => {
    const editor = new Editor({ extensions: [StarterKit, FloatingImage], content: '<p>A<span data-editor-image><img src="drag.png"></span>B</p><p>CD</p>' });
    const original = editor.getJSON();
    const { result } = renderHook(() => useEditorImageDrop({ editorRef: { current: editor } }));
    const anchor = document.createElement('span'); anchor.className = 'editor-image-node';
    const image = document.createElement('img'); anchor.appendChild(image);
    vi.spyOn(editor.view, 'posAtDOM').mockReturnValue(2);
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 7, inside: 5 });
    result.current.handleDragStart(editor.view, { target: image, clientX: 0, clientY: 0, dataTransfer: { setDragImage: vi.fn() } } as unknown as DragEvent);
    window.dispatchEvent(new Event('dragend'));
    const drop = { dataTransfer: { files: [] }, clientX: 0, clientY: 0, preventDefault: vi.fn() } as unknown as DragEvent;
    expect(result.current.handleDrop(editor.view, drop)).toBe(false);
    expect(drop.preventDefault).not.toHaveBeenCalled();
    expect(editor.getJSON()).toEqual(original);
    editor.destroy();
  });
  it('moves an image only for a genuine internal drag of that image', () => {
    const editor = new Editor({ extensions: [StarterKit, FloatingImage], content: '<p>A<span data-editor-image><img src="drag.png"></span>B</p><p>CD</p>' });
    const original = editor.getJSON();
    const { result } = renderHook(() => useEditorImageDrop({ editorRef: { current: editor } }));
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 7, inside: 5 });
    const drop = () => ({ dataTransfer: { files: [] }, clientX: 0, clientY: 0, preventDefault: vi.fn() } as unknown as DragEvent);
    // External text dropped while the image is selected.
    editor.commands.setNodeSelection(2);
    expect(result.current.handleDrop(editor.view, drop())).toBe(false);
    // Internal text drag that starts at the image.
    editor.commands.setTextSelection({ from: 2, to: 4 });
    editor.view.dragging = { slice: editor.state.selection.content(), move: true };
    expect(result.current.handleDrop(editor.view, drop())).toBe(false);
    editor.view.dragging = null;
    expect(editor.getJSON()).toEqual(original);
    editor.destroy();
  });
  it('refuses an inline image drop into a code block without throwing', () => {
    const editor = new Editor({ extensions: [StarterKit, FloatingImage], content: '<p>A<span data-editor-image><img src="drag.png"></span>B</p><pre><code>codice</code></pre>' });
    const { result } = renderHook(() => useEditorImageDrop({ editorRef: { current: editor } }));
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 8, inside: 5 });
    editor.commands.setNodeSelection(2);
    const original = editor.getJSON();
    editor.view.dragging = { slice: editor.state.selection.content(), move: true };
    const drop = { dataTransfer: { files: [] }, clientX: 0, clientY: 0, preventDefault: vi.fn() } as unknown as DragEvent;
    expect(result.current.handleDrop(editor.view, drop)).toBe(true);
    editor.view.dragging = null;
    expect(editor.getJSON()).toEqual(original);
    editor.destroy();
  });
  it('initializes with handler functions', () => {
    const editorRef = { current: null };
    const { result } = renderHook(() => useEditorImageDrop({ editorRef }));

    expect(typeof result.current.insertImageFiles).toBe('function');
    expect(typeof result.current.handleDragStart).toBe('function');
    expect(typeof result.current.handlePaste).toBe('function');
    expect(typeof result.current.handleDrop).toBe('function');
    expect(typeof result.current.transformPastedHTML).toBe('function');
  });

  it('retains explicit color and background-color during formatted paste', () => {
    const editorRef = { current: null };
    const { result } = renderHook(() => useEditorImageDrop({ editorRef }));

    const inputHtml = '<p style="color: red; background-color: yellow; font-weight: bold;">Test text</p>';
    const outputHtml = result.current.transformPastedHTML(inputHtml);

    expect(outputHtml).toContain('color: red');
    expect(outputHtml).toContain('background-color: yellow');
    expect(outputHtml).toContain('Test text');
    // A browser page copy carries the page theme instead: drop its colours.
    const pageCopy = result.current.transformPastedHTML('<p style="color: red; background-color: yellow; font-weight: bold; orphans: 2; widows: 2; -webkit-text-stroke-width: 0px;">Test text</p>');
    expect(pageCopy).not.toMatch(/(^|[\s;"])(background-)?color:/);
    expect(pageCopy).toContain('font-weight: bold');
  });

  it('retains explicit font sizes in pasted headings and nested spans', () => {
    const editorRef = { current: null };
    const { result } = renderHook(() => useEditorImageDrop({ editorRef }));

    const inputHtml = '<h1 style="font-size: 14pt; color: red;"><span style="font-size: 11pt;">Heading Text</span></h1>';
    const outputHtml = result.current.transformPastedHTML(inputHtml);

    expect(outputHtml).toContain('font-size: 14pt');
    expect(outputHtml).toContain('font-size: 11pt');
    expect(outputHtml).toContain('color: red');
    expect(outputHtml).toContain('Heading Text');
  });

  it('insertImageFiles does nothing if editorRef is null or no image files passed', async () => {
    const editorRef = { current: null };
    const { result } = renderHook(() => useEditorImageDrop({ editorRef }));

    await result.current.insertImageFiles([]);
    const nonImageFile = new File(['hello'], 'test.txt', { type: 'text/plain' });
    await result.current.insertImageFiles([nonImageFile]);
  });

  it('insertImageFiles optimizes image and inserts floatingImage content into editor', async () => {
    const insertContentMock = vi.fn().mockReturnThis();
    const focusMock = vi.fn().mockReturnValue({ insertContent: insertContentMock });
    const runMock = vi.fn();
    insertContentMock.mockReturnValue({ run: runMock });

    const mockEditor = {
      chain: vi.fn().mockReturnValue({ focus: focusMock }),
    } as unknown as TiptapEditor;

    const editorRef = { current: mockEditor };
    const { result } = renderHook(() => useEditorImageDrop({ editorRef }));

    const optimizeSpy = vi.spyOn(editorImages, 'readAndOptimizeImageAsDataUrl').mockResolvedValue('data:image/jpeg;base64,mockoptimized');

    const imageFile = new File(['binarydata'], 'photo.png', { type: 'image/png' });
    await result.current.insertImageFiles([imageFile]);

    expect(optimizeSpy).toHaveBeenCalledWith(imageFile);
    expect(insertContentMock).toHaveBeenCalledWith([
      {
        type: 'floatingImage',
        attrs: {
          src: 'data:image/jpeg;base64,mockoptimized',
          alt: 'photo.png',
          title: 'photo.png',
          width: 56,
        },
      },
    ]);
    expect(runMock).toHaveBeenCalled();
  });

  it('handlePaste returns false if no image files present in clipboard', () => {
    const editorRef = { current: null };
    const { result } = renderHook(() => useEditorImageDrop({ editorRef }));

    const fakeView = {} as unknown as EditorView;
    const fakeEvent = {
      clipboardData: { files: [] },
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent;

    const handled = result.current.handlePaste(fakeView, fakeEvent);
    expect(handled).toBe(false);
    expect(fakeEvent.preventDefault).not.toHaveBeenCalled();
  });

  it('handlePaste intercepts image files and prevents default', () => {
    const editorRef = { current: null };
    const { result } = renderHook(() => useEditorImageDrop({ editorRef }));

    const imageFile = new File(['img'], 'pic.png', { type: 'image/png' });
    const fakeView = {} as unknown as EditorView;
    const fakeEvent = {
      clipboardData: { files: [imageFile] },
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent;

    const handled = result.current.handlePaste(fakeView, fakeEvent);
    expect(handled).toBe(true);
    expect(fakeEvent.preventDefault).toHaveBeenCalled();
  });

  it.each([
    '<img src="https://example.test/unavailable.svg" alt="Respiratory burst - Wikipedia">',
    '<!--StartFragment--><a href="https://example.test"><img src="https://example.test/unavailable.png"></a><!--EndFragment-->',
    '<div><span> <img src="blob:https://example.test/expired"> </span></div>',
  ])('embeds the image file from browser Copy image despite its HTML reference: %s', async html => {
    const editor = new Editor({ extensions: [StarterKit, FloatingImage], content: '<p>Prima</p>' });
    editor.commands.setTextSelection(6);
    const before = editor.getJSON();
    const { result } = renderHook(() => useEditorImageDrop({ editorRef: { current: editor } }));
    const src = 'data:image/png;base64,embedded';
    const optimizeSpy = vi.spyOn(editorImages, 'readAndOptimizeImageAsDataUrl').mockResolvedValue(src);
    const file = new File(['image pixels'], 'image.png', { type: 'image/png' });
    const event = {
      clipboardData: { files: [file], getData: (type: string) => type === 'text/html' ? html : '' },
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent;
    try {
      expect(result.current.handlePaste(editor.view, event)).toBe(true);
      expect(event.preventDefault).toHaveBeenCalled();
      await waitFor(() => expect(editor.getHTML()).toContain(src));
      expect(optimizeSpy).toHaveBeenCalledWith(file);
      expect(editor.getHTML()).not.toContain('example.test');
      expect(editor.getText()).toBe('Prima');
      const pasted = editor.getJSON();
      const reopened = new Editor({ extensions: [StarterKit, FloatingImage], content: editor.getHTML() });
      expect(reopened.getHTML()).toEqual(editor.getHTML());
      expect(reopened.getText()).toBe('Prima');
      reopened.destroy();
      editor.commands.undo();
      expect(editor.getJSON()).toEqual(before);
      editor.commands.redo();
      expect(editor.getJSON()).toEqual(pasted);
    } finally {
      optimizeSpy.mockRestore();
      editor.destroy();
    }
  });

  it.each([
    '<p>Testo <img src="https://example.test/image.png"></p>',
    '<table><tr><td><img src="https://example.test/image.png"></td></tr></table>',
    '<ul><li><img src="https://example.test/image.png"></li></ul>',
    '<img src="one.png"><img src="two.png">',
    '<p><img src="one.png"></p><p></p>',
    '<span data-editor-image data-layout="wrap" data-width="35"><img src="one.png"></span>',
  ])('keeps formatted HTML when it carries document content or editor image layout: %s', html => {
    const { result } = renderHook(() => useEditorImageDrop({ editorRef: { current: null } }));
    const event = {
      clipboardData: {
        files: [new File(['pixels'], 'image.png', { type: 'image/png' })],
        getData: (type: string) => type === 'text/html' ? html : '',
      },
      preventDefault: vi.fn(),
    } as unknown as ClipboardEvent;
    expect(result.current.handlePaste({} as EditorView, event)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('handleDrop handles file drops directly', () => {
    const editorRef = { current: null };
    const { result } = renderHook(() => useEditorImageDrop({ editorRef }));

    const imageFile = new File(['img'], 'drop.png', { type: 'image/png' });
    const fakeView = {} as unknown as EditorView;
    const fakeEvent = {
      dataTransfer: { files: [imageFile] },
      preventDefault: vi.fn(),
    } as unknown as DragEvent;

    const handled = result.current.handleDrop(fakeView, fakeEvent);
    expect(handled).toBe(true);
    expect(fakeEvent.preventDefault).toHaveBeenCalled();
  });

});
