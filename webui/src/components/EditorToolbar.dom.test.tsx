import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { act, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TextStyle } from '@tiptap/extension-text-style';
import FontFamily from '@tiptap/extension-font-family';
import { EditorDocumentStyle } from '../editorDocumentStyle';
import { FontSize } from '../editorExtensions';
import { MenuBar, PHONE_TOOLBAR_HIDE_DELAY_MS } from './EditorToolbar';
import { KebabMenu } from './KebabMenu';
import type { Editor as TiptapEditor } from '@tiptap/core';

const createMockEditor = (canUndo = true, canRedo = true) => {
  const undoRun = vi.fn().mockReturnValue(true);
  const redoRun = vi.fn().mockReturnValue(true);

  const editor = {
    isActive: vi.fn().mockReturnValue(false),
    can: vi.fn(() => ({
      undo: () => canUndo,
      redo: () => canRedo,
    })),
    getAttributes: vi.fn().mockReturnValue({}),
    chain: vi.fn(() => ({
      focus: vi.fn().mockReturnThis(),
      undo: vi.fn(() => ({ run: undoRun })),
      redo: vi.fn(() => ({ run: redoRun })),
      toggleBold: vi.fn().mockReturnThis(),
      toggleItalic: vi.fn().mockReturnThis(),
      toggleUnderline: vi.fn().mockReturnThis(),
      toggleStrike: vi.fn().mockReturnThis(),
      unsetAllMarks: vi.fn().mockReturnThis(),
      clearNodes: vi.fn().mockReturnThis(),
      toggleBulletList: vi.fn().mockReturnThis(),
      toggleOrderedList: vi.fn().mockReturnThis(),
      toggleBlockquote: vi.fn().mockReturnThis(),
      run: vi.fn().mockReturnValue(true),
    })),
    on: vi.fn(),
    off: vi.fn(),
    // Being edited: a phone shows its toolbar only then.
    isFocused: true,
  };

  return { editor, undoRun, redoRun };
};

describe('EditorToolbar MenuBar', () => {
  it('renders zoom dropdown after undo/redo and before heading select', () => {
    const { editor } = createMockEditor();
    const onZoomChange = vi.fn();

    const { container } = render(
      <MenuBar
        editor={editor as unknown as TiptapEditor}
        onOpenMath={vi.fn()} onOpenImagePicker={vi.fn()}
        showFindReplace={false}
        onToggleFindReplace={vi.fn()}
        onOpenLink={vi.fn()}
        zoomLevel={100}
        onZoomChange={onZoomChange}
      />
    );

    const toolbar = container.querySelector('.editor-toolbar');
    expect(toolbar).not.toBeNull();

    // Style, font and size open the line as in Google Docs; then from the most used tools to the
    // least used, so a narrow window folds the rare text tools and zoom first.
    const order = [
      'Annulla (Ctrl+Z)', 'Ripeti (Ctrl+Y)', 'Stile paragrafo', 'Carattere', 'Dimensione carattere',
      'Grassetto (Ctrl+B)', 'Evidenziatore', 'Elenco puntato', 'Trova e sostituisci (Ctrl+H)',
      'Inserisci formula matematica (LaTeX)', 'Inserisci link, immagine o video',
      'Allineamento testo', 'Apice e pedice', 'Altra formattazione', 'Livello di zoom',
    ].map(title => screen.getByTitle(title));
    order.slice(1).forEach((control, index) => {
      expect(order[index].compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });

  it('opens zoom dropdown and triggers onZoomChange with selected value', () => {
    const { editor } = createMockEditor();
    const onZoomChange = vi.fn();

    render(
      <MenuBar
        editor={editor as unknown as TiptapEditor}
        onOpenMath={vi.fn()} onOpenImagePicker={vi.fn()}
        showFindReplace={false}
        onToggleFindReplace={vi.fn()}
        onOpenLink={vi.fn()}
        zoomLevel={100}
        onZoomChange={onZoomChange}
      />
    );

    const zoomBtn = screen.getByTitle('Livello di zoom');
    expect(zoomBtn.textContent).toContain('100%');

    fireEvent.click(zoomBtn);

    const opt150 = screen.getByRole('button', { name: '150%' });
    fireEvent.click(opt150);

    expect(onZoomChange).toHaveBeenCalledWith(150);
  });

  it('renders safely and disables buttons when editor.can() lacks undo and redo functions', () => {
    const editorWithoutUndo = {
      isActive: vi.fn().mockReturnValue(false),
      can: vi.fn(() => ({})), // no undo or redo defined
      getAttributes: vi.fn().mockReturnValue({}),
      chain: vi.fn(() => ({
        focus: vi.fn().mockReturnThis(),
        run: vi.fn().mockReturnValue(true),
      })),
      on: vi.fn(),
      off: vi.fn(),
    };

    expect(() => {
      render(
        <MenuBar
          editor={editorWithoutUndo as unknown as TiptapEditor}
          onOpenMath={vi.fn()} onOpenImagePicker={vi.fn()}
          showFindReplace={false}
          onToggleFindReplace={vi.fn()}
        onOpenLink={vi.fn()}
        />
      );
    }).not.toThrow();

    const undoBtn = screen.getByTitle('Annulla (Ctrl+Z)') as HTMLButtonElement;
    const redoBtn = screen.getByTitle('Ripeti (Ctrl+Y)') as HTMLButtonElement;

    expect(undoBtn.disabled).toBe(true);
    expect(redoBtn.disabled).toBe(true);

    // Clicking does not crash
    expect(() => {
      fireEvent.click(undoBtn);
      fireEvent.click(redoBtn);
    }).not.toThrow();
  });

  it('refreshes the font control between paragraphs that differ only in paragraph style', () => {
    const editor = new Editor({ extensions: [StarterKit, TextStyle, FontFamily, EditorDocumentStyle], content: '<p style="font-family: Georgia, serif">Uno</p><p>Due</p>' });
    try {
      editor.commands.setTextSelection(2);
      render(
        <MenuBar
          editor={editor}
          onOpenMath={vi.fn()} onOpenImagePicker={vi.fn()}
          showFindReplace={false}
          onToggleFindReplace={vi.fn()}
          onOpenLink={vi.fn()}
          zoomLevel={100}
          onZoomChange={vi.fn()}
        />
      );
      expect(screen.getByTitle('Carattere').textContent).toContain('Georgia');
      act(() => { editor.commands.setTextSelection(7); });
      expect(screen.getByTitle('Carattere').textContent).toContain('Arial');
    } finally { editor.destroy(); }
  });

  it('keeps the editor focused when toolbar and dropdown buttons are pressed', () => {
    const editor = new Editor({ extensions: [StarterKit], content: '<p>Uno</p>' });
    try {
      render(
        <MenuBar
          editor={editor}
          onOpenMath={vi.fn()} onOpenImagePicker={vi.fn()}
          showFindReplace={false}
          onToggleFindReplace={vi.fn()}
          onOpenLink={vi.fn()}
        />
      );
      const list = screen.getByTitle('Elenco puntato');
      // fireEvent returns false once the default (moving focus to the button) is cancelled.
      expect(fireEvent.mouseDown(list)).toBe(false);
      expect(fireEvent.mouseDown(list.querySelector('svg')!)).toBe(false);
      // Secondary buttons keep their native behaviour.
      expect(fireEvent.mouseDown(list, { button: 2 })).toBe(true);
      fireEvent.click(list);
      expect(editor.isActive('bulletList')).toBe(true);

      // Portalled dropdown items bubble through React to the toolbar.
      fireEvent.click(screen.getByTitle('Allineamento testo'));
      expect(fireEvent.mouseDown(screen.getByRole('button', { name: 'Al centro' }))).toBe(false);

      // Text fields inside toolbar panels still take focus.
      fireEvent.click(screen.getByRole('button', { name: 'Inserisci' }));
      fireEvent.click(screen.getByRole('button', { name: 'Link' }));
      const input = screen.getByPlaceholderText('https://...');
      expect(fireEvent.mouseDown(input)).toBe(true);
    } finally { editor.destroy(); }
  });

  it('keeps the most used phone tools on one scrolling row, between pinned undo/redo and "A"', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    try {
      const { editor } = createMockEditor();
      const onOpenMath = vi.fn();
      const onOpenImagePicker = vi.fn();
      const { container } = render(
        <MenuBar
          editor={editor as unknown as TiptapEditor}
          onOpenMath={onOpenMath} onOpenImagePicker={onOpenImagePicker}
          showFindReplace={false}
          onToggleFindReplace={vi.fn()}
          onOpenLink={vi.fn()}
          zoomLevel={100}
          onZoomChange={vi.fn()}
        />
      );

      // One row, no arrow and no second row: like Google Docs, it scrolls sideways.
      const row = container.querySelector<HTMLElement>('.editor-toolbar-row')!;
      expect(screen.queryByRole('button', { name: 'Altri strumenti' })).toBeNull();
      const order = [
        'Grassetto (Ctrl+B)', 'Corsivo (Ctrl+I)',
        'Sottolineato (Ctrl+U)', 'Evidenziatore', 'Colore testo', 'Elenco puntato', 'Elenco numerato',
        'Allineamento testo', 'Livello di zoom',
      ].map(title => within(row).getByTitle(title));
      // Undo and redo are pinned before the row, "A" (and here "+") after it: they never scroll.
      const start = container.querySelector<HTMLElement>('.editor-toolbar-pinned.is-start')!;
      const end = container.querySelector<HTMLElement>('.editor-toolbar-pinned.is-end')!;
      expect(Array.from(start.children, button => button.getAttribute('title'))).toEqual(['Annulla (Ctrl+Z)', 'Ripeti (Ctrl+Y)']);
      expect(start.nextElementSibling).toBe(row);
      expect(row.nextElementSibling).toBe(end);
      expect(within(end).getByRole('button', { name: 'Formato' })).toBeTruthy();
      order.slice(1).forEach((control, index) => {
        expect(order[index].compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      });
      // Like Docs, style, font, size and the rarer marks wait in the "A" sheet; search is in the
      // header menu and the inserts under "+".
      for (const title of ['Stile paragrafo', 'Carattere', 'Dimensione carattere', 'Barrato', 'Apice e pedice', 'Citazione', 'Rimuovi formattazione (Ctrl+\\)', 'Trova e sostituisci (Ctrl+H)']) {
        expect(within(row).queryByTitle(title)).toBeNull();
      }
      expect(row.querySelector('[title^="Inserisci"]')).toBeNull();
      const format = screen.getByRole('button', { name: 'Formato' });
      expect(row.contains(format)).toBe(false);
      expect(format.compareDocumentPosition(container.querySelector('.editor-insert-menu')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      // The edge fades only where tools hide (jsdom has no layout: fake the scroller's sizes).
      Object.defineProperties(row, {
        scrollWidth: { configurable: true, value: 700 },
        clientWidth: { configurable: true, value: 300 },
        scrollLeft: { configurable: true, writable: true, value: 0 },
      });
      fireEvent.scroll(row);
      expect(row.hasAttribute('data-more-right')).toBe(true);
      expect(row.hasAttribute('data-more-left')).toBe(false);
      row.scrollLeft = 400;
      fireEvent.scroll(row);
      expect(row.hasAttribute('data-more-right')).toBe(false);
      expect(row.hasAttribute('data-more-left')).toBe(true);

      // The index moved to the header menu; links, images, formulas and videos are listed by
      // name under "+".
      expect(screen.queryByRole('button', { name: 'Indice' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Inserisci' }));
      for (const label of ['Link', 'Immagine', 'Formula', 'Video YouTube']) {
        expect(screen.getByRole('button', { name: label })).toBeTruthy();
      }
      fireEvent.click(screen.getByRole('button', { name: 'Formula' }));
      expect(onOpenMath).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Inserisci' }));
      fireEvent.click(screen.getByRole('button', { name: 'Immagine' }));
      expect(onOpenImagePicker).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps "+" beside "A" on a phone and leaves the zoom to the header menu', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    try {
      const { editor, undoRun } = createMockEditor();
      const onOpenMath = vi.fn();
      const { container } = render(
        <MenuBar
          editor={editor as unknown as TiptapEditor}
          onOpenMath={onOpenMath} onOpenImagePicker={vi.fn()}
          showFindReplace={false}
          onToggleFindReplace={vi.fn()}
          onOpenLink={vi.fn()}
          zoomLevel={100}
          onZoomChange={vi.fn()}
          zoomInHeaderMenu
        />
      );
      const row = container.querySelector<HTMLElement>('.editor-toolbar-row')!;
      // "+" changes the text like "A", so it stays on the toolbar beside it, not in the header.
      const end = container.querySelector<HTMLElement>('.editor-toolbar-pinned.is-end')!;
      expect(Array.from(end.querySelectorAll('button'), button => button.getAttribute('aria-label'))).toEqual(['Formato', 'Inserisci']);
      const start = container.querySelector<HTMLElement>('.editor-toolbar-pinned.is-start')!;
      expect(within(start).getByTitle('Annulla (Ctrl+Z)')).toBeTruthy();
      expect(row.firstElementChild?.getAttribute('title')).toBe('Grassetto (Ctrl+B)');
      expect(within(row).queryByTitle('Livello di zoom')).toBeNull();

      fireEvent.click(within(start).getByTitle('Annulla (Ctrl+Z)'));
      expect(undoRun).toHaveBeenCalledTimes(1);
      fireEvent.click(within(end).getByRole('button', { name: 'Inserisci' }));
      fireEvent.click(screen.getByRole('button', { name: 'Formula' }));
      expect(onOpenMath).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('formats from the phone "A" sheet without bringing the keyboard back', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    const editor = new Editor({
      extensions: [StarterKit, TextStyle, FontFamily, FontSize, EditorDocumentStyle],
      content: '<p>Uno due</p><ul><li><p>a</p></li><li><p>b</p></li></ul>',
    });
    try {
      editor.commands.setTextSelection({ from: 1, to: 4 });
      // Typing, as when "A" is reached: a phone shows its toolbar only while the text is edited.
      // The detached view of jsdom cannot take the focus.
      vi.spyOn(editor, 'isFocused', 'get').mockReturnValue(true);
      render(
        <MenuBar
          editor={editor}
          onOpenMath={vi.fn()} onOpenImagePicker={vi.fn()}
          showFindReplace={false}
          onToggleFindReplace={vi.fn()}
          onOpenLink={vi.fn()}
        />
      );
      const blur = vi.spyOn(editor.view.dom, 'blur');
      const focus = vi.spyOn(editor.view, 'focus');
      const format = screen.getByRole('button', { name: 'Formato' });

      // "A" puts the keyboard away and opens the sheet on the text tab.
      fireEvent.click(format);
      expect(blur).toHaveBeenCalledTimes(1);
      expect(format.getAttribute('aria-expanded')).toBe('true');
      const sheet = screen.getByRole('dialog', { name: 'Formato' });
      expect(within(sheet).getByRole('tab', { name: 'Testo' }).getAttribute('aria-selected')).toBe('true');

      // Its commands act on the selection without focusing the editor.
      fireEvent.click(within(sheet).getByRole('button', { name: 'Grassetto' }));
      expect(editor.isActive('bold')).toBe(true);
      expect(within(sheet).getByRole('button', { name: 'Grassetto' }).getAttribute('aria-pressed')).toBe('true');
      const size = () => Number(sheet.querySelector('.phone-format-size')!.textContent!.replace(' pt', ''));
      const before = size();
      // As in Docs, − and + move one point, not to the next size of the list.
      fireEvent.click(within(sheet).getByRole('button', { name: 'Aumenta dimensione' }));
      fireEvent.click(within(sheet).getByRole('button', { name: 'Aumenta dimensione' }));
      expect(size()).toBe(before + 2);
      fireEvent.click(within(sheet).getByRole('button', { name: 'Riduci dimensione' }));
      expect(size()).toBe(before + 1);
      expect(editor.getAttributes('textStyle').fontSize).toBe(`${before + 1}pt`);

      // Style has a page of its own, with a way back to the tabs.
      fireEvent.click(within(sheet).getByRole('button', { name: /Stile/ }));
      fireEvent.click(within(sheet).getByRole('button', { name: 'Titolo 2' }));
      expect(editor.isActive('heading', { level: 2 })).toBe(true);
      fireEvent.click(within(sheet).getByRole('button', { name: 'Indietro' }));
      expect(within(sheet).getByRole('tab', { name: 'Paragrafo' })).toBeTruthy();

      // A phone has no Tab key: the paragraph tab nests a list item.
      fireEvent.click(within(sheet).getByRole('tab', { name: 'Paragrafo' }));
      let second = 0;
      editor.state.doc.descendants((node, pos) => { if (node.text === 'b') second = pos + 1; });
      act(() => { editor.commands.setTextSelection(second); });
      fireEvent.click(within(sheet).getByRole('button', { name: 'Aumenta rientro' }));
      expect(editor.getHTML()).toContain('<li><p>a</p><ul><li><p>b</p></li></ul></li>');
      expect(focus).not.toHaveBeenCalled();

      // A tap on the page closes it; so does "A" again after reopening. Either way it slides back
      // down first, so it leaves the page once that is done.
      fireEvent.pointerDown(document.body);
      expect(format.getAttribute('aria-expanded')).toBe('false');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Formato' })).toBeNull());
      fireEvent.click(format);
      expect(screen.getByRole('dialog', { name: 'Formato' })).toBeTruthy();
      fireEvent.click(format);
      expect(format.getAttribute('aria-expanded')).toBe('false');
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Formato' })).toBeNull());
    } finally {
      editor.destroy();
      vi.unstubAllGlobals();
    }
  });

  it('opens the link panel under "+" on a phone, where the link button is hidden', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    try {
      const { editor } = createMockEditor();
      // Like RichTextEditor: "+" → Link, "+" → Video YouTube, Ctrl+K and the context menu all
      // bump the request the toolbar's hidden link button answers.
      const Harness = () => {
        const [linkRequest, setLinkRequest] = useState(0);
        return (
          <MenuBar
            editor={editor as unknown as TiptapEditor}
            onOpenMath={vi.fn()} onOpenImagePicker={vi.fn()}
            showFindReplace={false}
            onToggleFindReplace={vi.fn()}
            linkRequest={linkRequest}
            onOpenLink={() => setLinkRequest(request => request + 1)}
          />
        );
      };
      const { container } = render(<Harness />);
      expect(screen.queryByTitle('Inserisci link (Ctrl+K)')).toBeNull();
      expect(document.querySelector('.link-panel')).toBeNull();

      // jsdom has no layout: place "+" at the right end of the toolbar.
      const anchor = container.querySelector<HTMLElement>('.editor-insert-menu')!;
      anchor.getBoundingClientRect = () => ({ top: 8, bottom: 44, left: 330, right: 366, width: 36, height: 36, x: 330, y: 8, toJSON: () => ({}) });

      fireEvent.click(screen.getByRole('button', { name: 'Inserisci' }));
      fireEvent.click(screen.getByRole('button', { name: 'Link' }));
      const panel = document.querySelector<HTMLElement>('.link-panel')!;
      expect(panel).toBeTruthy();
      expect(within(panel).getByPlaceholderText('https://...')).toBeTruthy();
      expect(panel.style.top).toBe('50px');
      expect(panel.style.left).toBe('330px');

      // Closed by a tap elsewhere, the video entry opens it again.
      fireEvent.mouseDown(document.body);
      await waitFor(() => expect(document.querySelector('.link-panel')).toBeNull());
      fireEvent.click(screen.getByRole('button', { name: 'Inserisci' }));
      fireEvent.click(screen.getByRole('button', { name: 'Video YouTube' }));
      expect(document.querySelector('.link-panel')).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // The insert menu's "Video YouTube" and Ctrl+K share one link field. The YouTube variant stuck
  // to it, so the next Ctrl+K (or context-menu "Link") asked for a YouTube address.
  it.each([
    ['desktop', () => false],
    ['phone', (query: string) => query === '(max-width: 640px)'],
  ] as const)('opens the plain link field on Ctrl+K after "Video YouTube" (%s)', async (_layout, matches) => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: matches(query) }));
    try {
      const { editor } = createMockEditor();
      let requestLink = () => {};
      const Harness = () => {
        const [linkRequest, setLinkRequest] = useState(0);
        requestLink = () => setLinkRequest(request => request + 1);
        return (
          <MenuBar
            editor={editor as unknown as TiptapEditor}
            onOpenMath={vi.fn()} onOpenImagePicker={vi.fn()}
            showFindReplace={false}
            onToggleFindReplace={vi.fn()}
            linkRequest={linkRequest}
            onOpenLink={() => requestLink()}
          />
        );
      };
      render(<Harness />);

      fireEvent.click(screen.getByRole('button', { name: 'Inserisci' }));
      fireEvent.click(screen.getByRole('button', { name: 'Video YouTube' }));
      expect(screen.getByRole('textbox', { name: 'Incolla link YouTube' })).toBeTruthy();
      fireEvent.mouseDown(document.body);
      await waitFor(() => expect(document.querySelector('.link-panel')).toBeNull());

      // Ctrl+K in RichTextEditor bumps the same request.
      act(() => requestLink());
      const panel = document.querySelector<HTMLElement>('.link-panel')!;
      expect(within(panel).getByRole('textbox', { name: 'Indirizzo URL del link' })).toBeTruthy();
      expect(within(panel).getByPlaceholderText('https://...')).toBeTruthy();
      expect(within(panel).getByRole('button', { name: 'Applica' })).toBeTruthy();
      expect(within(panel).queryByRole('textbox', { name: 'Incolla link YouTube' })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the full desktop toolbar with grouped inserts and extra formatting above phone width', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    try {
      const { editor } = createMockEditor();
      const { container } = render(
        <MenuBar
          editor={editor as unknown as TiptapEditor}
          onOpenMath={vi.fn()} onOpenImagePicker={vi.fn()}
          showFindReplace={false}
          onToggleFindReplace={vi.fn()}
          onOpenLink={vi.fn()}
        />
      );
      expect(container.querySelector('.editor-toolbar-row')).toBeNull();
      expect(screen.getByRole('button', { name: 'Inserisci' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Altra formattazione' })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Altra formattazione' }));
      expect(screen.getByRole('button', { name: 'Barrato' })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  // jsdom has no layout: groups from wrapFrom on report a second line, and the stubbed
  // ResizeObserver lets the test resize the window. Like a real one, it only reports for an
  // element it observes that is still on the page, until it is disconnected.
  const stubToolbarLayout = () => {
    let wrapFrom = Infinity;
    const observers: Array<{ callback: () => void; targets: Element[] }> = [];
    vi.stubGlobal('ResizeObserver', class {
      private entry: { callback: () => void; targets: Element[] };
      constructor(callback: () => void) {
        this.entry = { callback, targets: [] };
        observers.push(this.entry);
      }
      observe(target: Element) { this.entry.targets.push(target); }
      disconnect() { this.entry.targets = []; }
    });
    const offsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop');
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
      configurable: true,
      get(this: HTMLElement) {
        const parent = this.parentElement;
        if (!parent?.classList.contains('editor-toolbar-groups')) return 0;
        return Array.from(parent.children).indexOf(this) >= wrapFrom ? 40 : 0;
      },
    });
    const resize = (from: number) => {
      wrapFrom = from;
      act(() => observers
        .filter(({ targets }) => targets.some(target => target.isConnected))
        .forEach(({ callback }) => callback()));
    };
    const restore = () => {
      if (offsetTop) Object.defineProperty(HTMLElement.prototype, 'offsetTop', offsetTop);
      vi.unstubAllGlobals();
    };
    return { resize, restore };
  };

  it('folds the toolbar groups that wrap behind the arrow and opens them on request', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const { resize, restore } = stubToolbarLayout();
    try {
      const { editor } = createMockEditor();
      const { container } = render(
        <MenuBar
          editor={editor as unknown as TiptapEditor}
          onOpenMath={vi.fn()} onOpenImagePicker={vi.fn()}
          showFindReplace={false}
          onToggleFindReplace={vi.fn()}
          onOpenLink={vi.fn()}
        />
      );
      const toolbar = container.querySelector('.editor-toolbar-full')!;
      const groups = Array.from(container.querySelector('.editor-toolbar-groups')!.children);
      const groupOf = (title: string) => groups.find(group => group.querySelector(`[title^="${title}"]`))!;

      // Everything fits: one line and no arrow, as on a wide desktop window.
      expect(screen.queryByRole('button', { name: 'Altri strumenti' })).toBeNull();

      // A narrower window: the lists and search wrap and fold, bold stays on the first line.
      resize(groups.indexOf(groupOf('Elenco puntato')));
      const more = screen.getByRole('button', { name: 'Altri strumenti' });
      expect(more.getAttribute('aria-expanded')).toBe('false');
      expect(groupOf('Elenco puntato').hasAttribute('data-wrapped')).toBe(true);
      expect(groupOf('Elenco puntato').hasAttribute('data-line-start')).toBe(true);
      expect(groupOf('Trova e sostituisci').hasAttribute('data-wrapped')).toBe(true);
      expect(groupOf('Grassetto').hasAttribute('data-wrapped')).toBe(false);
      expect(toolbar.classList.contains('is-expanded')).toBe(false);

      fireEvent.click(more);
      expect(more.getAttribute('aria-expanded')).toBe('true');
      expect(toolbar.classList.contains('is-expanded')).toBe(true);

      // Wide again: the arrow goes and the lines close, so the next overflow starts folded.
      resize(Infinity);
      expect(screen.queryByRole('button', { name: 'Altri strumenti' })).toBeNull();
      expect(toolbar.classList.contains('is-expanded')).toBe(false);
      expect(groupOf('Elenco puntato').hasAttribute('data-wrapped')).toBe(false);
    } finally {
      restore();
    }
  });

  it('watches the groups row that appears after the toolbar mounts', () => {
    // A fresh load renders the toolbar before TipTap creates the editor, and a phone turned
    // sideways swaps the phone row for the full one: a resize must still fold what wraps.
    let phone = false;
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: phone && query === '(max-width: 640px)' }));
    const { resize, restore } = stubToolbarLayout();
    try {
      const { editor } = createMockEditor();
      const menuBar = (current: TiptapEditor | null) => (
        <MenuBar
          editor={current}
          onOpenMath={vi.fn()} onOpenImagePicker={vi.fn()}
          showFindReplace={false}
          onToggleFindReplace={vi.fn()}
          onOpenLink={vi.fn()}
        />
      );
      const arrow = () => screen.queryByRole('button', { name: 'Altri strumenti' });
      const { container, rerender } = render(menuBar(null));
      expect(container.querySelector('.editor-toolbar-groups')).toBeNull();

      rerender(menuBar(editor as unknown as TiptapEditor));
      expect(arrow()).toBeNull();
      resize(5);
      expect(arrow()).toBeTruthy();
      resize(Infinity);
      expect(arrow()).toBeNull();

      // Phone and back: the new row is watched, not the one the phone layout dropped.
      phone = true;
      rerender(menuBar(editor as unknown as TiptapEditor));
      expect(container.querySelector('.editor-toolbar-groups')).toBeNull();
      phone = false;
      rerender(menuBar(editor as unknown as TiptapEditor));
      expect(arrow()).toBeNull();
      resize(5);
      expect(arrow()).toBeTruthy();
    } finally {
      restore();
    }
  });

  it('phone: shows the toolbar only while the text or a tool has the focus, keeping the text still', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    try {
      const { editor } = createMockEditor();
      const handlers: Record<string, (() => void)[]> = {};
      Object.assign(editor, {
        isFocused: false,
        on: vi.fn((event: string, handler: () => void) => { (handlers[event] ??= []).push(handler); }),
        off: vi.fn((event: string, handler: () => void) => { handlers[event] = (handlers[event] ?? []).filter(h => h !== handler); }),
      });
      const emit = (event: 'focus' | 'blur') => act(() => { handlers[event]?.forEach(handler => handler()); });
      // Like RichTextEditor: the toolbar sits above the scrolling page.
      const { container } = render(
        <div className="editor-shell">
          <MenuBar
            editor={editor as unknown as TiptapEditor}
            onOpenMath={vi.fn()} onOpenImagePicker={vi.fn()}
            showFindReplace={false}
            onToggleFindReplace={vi.fn()}
            onOpenLink={vi.fn()}
          />
          <div className="editor-page-container" />
        </div>
      );
      const bar = container.querySelector<HTMLElement>('.editor-toolbar-compact')!;
      const page = container.querySelector<HTMLElement>('.editor-page-container')!;
      Object.defineProperty(bar, 'offsetHeight', { configurable: true, get: () => (bar.hidden ? 0 : 56) });
      page.scrollTop = 300;

      // Reading: like Docs on a phone, the page has no toolbar.
      expect(bar.hidden).toBe(true);
      expect(screen.queryByRole('button', { name: 'Formato' })).toBeNull();

      // A tap in the text brings it, and the page scrolls by its height so the text stays put.
      emit('focus');
      expect(bar.hidden).toBe(false);
      expect(page.scrollTop).toBe(356);

      // The focus moving from the text to a tool (or its menu) keeps it.
      const bold = screen.getByRole('button', { name: 'Grassetto' });
      fireEvent.focusIn(bold);
      emit('blur');
      act(() => { vi.advanceTimersByTime(PHONE_TOOLBAR_HIDE_DELAY_MS * 2); });
      expect(bar.hidden).toBe(false);

      // With the keyboard away and no tool focused it goes, a moment later, and the text stays put.
      fireEvent.focusOut(bold);
      act(() => { vi.advanceTimersByTime(PHONE_TOOLBAR_HIDE_DELAY_MS - 1); });
      expect(bar.hidden).toBe(false);
      act(() => { vi.advanceTimersByTime(1); });
      expect(bar.hidden).toBe(true);
      expect(page.scrollTop).toBe(300);

      // A blur straight followed by the focus coming back never hides it.
      emit('focus');
      emit('blur');
      act(() => { vi.advanceTimersByTime(PHONE_TOOLBAR_HIDE_DELAY_MS - 1); });
      emit('focus');
      act(() => { vi.advanceTimersByTime(PHONE_TOOLBAR_HIDE_DELAY_MS); });
      expect(bar.hidden).toBe(false);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('phone: hides the toolbar again after the link panel goes while its field holds the focus', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    try {
      const { editor } = createMockEditor();
      const handlers: Record<string, (() => void)[]> = {};
      Object.assign(editor, {
        isFocused: false,
        on: vi.fn((event: string, handler: () => void) => { (handlers[event] ??= []).push(handler); }),
        off: vi.fn((event: string, handler: () => void) => { handlers[event] = (handlers[event] ?? []).filter(h => h !== handler); }),
      });
      const emit = (event: 'focus' | 'blur') => act(() => { handlers[event]?.forEach(handler => handler()); });
      const props = {
        editor: editor as unknown as TiptapEditor,
        onOpenMath: vi.fn(), onOpenImagePicker: vi.fn(),
        showFindReplace: false, onToggleFindReplace: vi.fn(), onOpenLink: vi.fn(),
      };
      const { container, rerender } = render(<MenuBar {...props} linkRequest={0} />);
      const bar = container.querySelector<HTMLElement>('.editor-toolbar-compact')!;
      // "+" → "Link": the panel, portalled under the body, takes the focus from the text.
      const openLink = (request: number) => {
        rerender(<MenuBar {...props} linkRequest={request} />);
        act(() => { vi.advanceTimersByTime(50); });
        const field = screen.getByRole('textbox', { name: 'Indirizzo URL del link' });
        expect(document.activeElement).toBe(field);
        return field;
      };

      emit('focus');
      openLink(1);
      emit('blur');
      act(() => { vi.advanceTimersByTime(PHONE_TOOLBAR_HIDE_DELAY_MS * 2); });
      expect(bar.hidden).toBe(false);

      // A tap in the text closes the panel with its field still focused, then the text blurs.
      fireEvent.pointerDown(document.body);
      expect(screen.queryByRole('textbox', { name: 'Indirizzo URL del link' })).toBeNull();
      emit('focus');
      emit('blur');
      act(() => { vi.advanceTimersByTime(PHONE_TOOLBAR_HIDE_DELAY_MS); });
      expect(bar.hidden).toBe(true);

      // A tap outside that never reaches the text puts it away too.
      openLink(2);
      expect(bar.hidden).toBe(false);
      fireEvent.pointerDown(document.body);
      expect(document.activeElement).toBe(document.body);
      // The check runs once the tap's handlers are done; the hide delay starts then.
      act(() => { vi.advanceTimersByTime(0); });
      act(() => { vi.advanceTimersByTime(PHONE_TOOLBAR_HIDE_DELAY_MS); });
      expect(bar.hidden).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  // The find box sits under the toolbar (top: 52px in the editor shell). Its field taking the focus
  // put the toolbar away, leaving the box floating a toolbar's height below the header.
  it('phone: keeps the toolbar while find and replace is open, its field holding the focus', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    try {
      const { editor } = createMockEditor();
      const handlers: Record<string, (() => void)[]> = {};
      Object.assign(editor, {
        isFocused: false,
        on: vi.fn((event: string, handler: () => void) => { (handlers[event] ??= []).push(handler); }),
        off: vi.fn((event: string, handler: () => void) => { handlers[event] = (handlers[event] ?? []).filter(h => h !== handler); }),
      });
      const emit = (event: 'focus' | 'blur') => act(() => { handlers[event]?.forEach(handler => handler()); });
      const props = {
        editor: editor as unknown as TiptapEditor,
        onOpenMath: vi.fn(), onOpenImagePicker: vi.fn(),
        onToggleFindReplace: vi.fn(), onOpenLink: vi.fn(),
      };
      const { container, rerender } = render(<MenuBar {...props} showFindReplace={false} />);
      const bar = container.querySelector<HTMLElement>('.editor-toolbar-compact')!;

      // Editing, then "…" → "Trova e sostituisci": the find field, outside the toolbar, takes the focus.
      emit('focus');
      rerender(<MenuBar {...props} showFindReplace />);
      emit('blur');
      act(() => { vi.advanceTimersByTime(PHONE_TOOLBAR_HIDE_DELAY_MS * 2); });
      expect(bar.hidden).toBe(false);

      // Closing it with the text unfocused puts the toolbar away, a moment later.
      rerender(<MenuBar {...props} showFindReplace={false} />);
      act(() => { vi.advanceTimersByTime(PHONE_TOOLBAR_HIDE_DELAY_MS); });
      expect(bar.hidden).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  // The context menu's "Inserisci link" held past the hide delay blurs the text and the toolbar
  // goes; the panel then measured a hidden "+" (no box) and opened over the title bar.
  it('phone: brings the toolbar back before the link panel measures "+", when asked for while it is away', () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    try {
      const { editor } = createMockEditor();
      const handlers: Record<string, (() => void)[]> = {};
      Object.assign(editor, {
        isFocused: false,
        on: vi.fn((event: string, handler: () => void) => { (handlers[event] ??= []).push(handler); }),
        off: vi.fn((event: string, handler: () => void) => { handlers[event] = (handlers[event] ?? []).filter(h => h !== handler); }),
      });
      const emit = (event: 'focus' | 'blur') => act(() => { handlers[event]?.forEach(handler => handler()); });
      const props = {
        editor: editor as unknown as TiptapEditor,
        onOpenMath: vi.fn(), onOpenImagePicker: vi.fn(),
        showFindReplace: false, onToggleFindReplace: vi.fn(), onOpenLink: vi.fn(),
      };
      const { container, rerender } = render(<MenuBar {...props} linkRequest={0} />);
      const bar = container.querySelector<HTMLElement>('.editor-toolbar-compact')!;
      // jsdom has no layout: "+" at the right end of the toolbar, with no box while the toolbar is hidden.
      const anchor = container.querySelector<HTMLElement>('.editor-insert-menu')!;
      anchor.getBoundingClientRect = () => (bar.hidden
        ? { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }
        : { top: 8, bottom: 44, left: 330, right: 366, width: 36, height: 36, x: 330, y: 8, toJSON: () => ({}) });

      emit('focus');
      emit('blur');
      act(() => { vi.advanceTimersByTime(PHONE_TOOLBAR_HIDE_DELAY_MS); });
      expect(bar.hidden).toBe(true);

      rerender(<MenuBar {...props} linkRequest={1} />);
      expect(bar.hidden).toBe(false);
      const panel = document.querySelector<HTMLElement>('.link-panel')!;
      expect(panel.style.top).toBe('50px');
      expect(panel.style.left).toBe('330px');

      // Its field takes the focus within the hide delay and keeps the toolbar from then on.
      act(() => { vi.advanceTimersByTime(50); });
      expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Indirizzo URL del link' }));
      act(() => { vi.advanceTimersByTime(PHONE_TOOLBAR_HIDE_DELAY_MS * 2); });
      expect(bar.hidden).toBe(false);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('phone: keeps the header\'s "…" menu open while the toolbar goes, a real scroll still closing it', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)' }));
    try {
      const { editor } = createMockEditor();
      const handlers: Record<string, (() => void)[]> = {};
      Object.assign(editor, {
        isFocused: false,
        on: vi.fn((event: string, handler: () => void) => { (handlers[event] ??= []).push(handler); }),
        off: vi.fn((event: string, handler: () => void) => { handlers[event] = (handlers[event] ?? []).filter(h => h !== handler); }),
      });
      const emit = (event: 'focus' | 'blur') => act(() => { handlers[event]?.forEach(handler => handler()); });
      // Like EditorFullPage: the header's "…" menu above the toolbar and the scrolling page.
      const { container } = render(
        <>
          <KebabMenu items={[{ label: 'Scarica .docx', onClick: vi.fn() }]} ariaLabel="Altre opzioni" />
          <div className="editor-shell">
            <MenuBar
              editor={editor as unknown as TiptapEditor}
              onOpenMath={vi.fn()} onOpenImagePicker={vi.fn()}
              showFindReplace={false}
              onToggleFindReplace={vi.fn()}
              onOpenLink={vi.fn()}
            />
            <div className="editor-page-container" />
          </div>
        </>
      );
      const bar = container.querySelector<HTMLElement>('.editor-toolbar-compact')!;
      const page = container.querySelector<HTMLElement>('.editor-page-container')!;
      Object.defineProperty(bar, 'offsetHeight', { configurable: true, get: () => (bar.hidden ? 0 : 56) });
      page.scrollTop = 300;
      const menuItem = () => screen.queryByRole('button', { name: 'Scarica .docx' });

      // A line tapped, then the "…": the text loses the focus and the toolbar goes a moment later.
      emit('focus');
      expect(page.scrollTop).toBe(356);
      fireEvent.click(screen.getByRole('button', { name: 'Altre opzioni' }));
      expect(menuItem()).toBeTruthy();
      emit('blur');
      act(() => { vi.advanceTimersByTime(PHONE_TOOLBAR_HIDE_DELAY_MS); });
      expect(bar.hidden).toBe(true);
      expect(page.scrollTop).toBe(300);
      // Real time from here, for the menu's exit. The page's scroll that keeps the text still
      // comes out before the next frame.
      vi.useRealTimers();
      fireEvent.scroll(page);
      await act(() => new Promise(resolve => setTimeout(resolve, 300)));
      expect(menuItem()).toBeTruthy();

      // The reader scrolling the page still closes it.
      page.scrollTop = 420;
      fireEvent.scroll(page);
      await waitFor(() => expect(menuItem()).toBeNull());
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('folds the title bar from the end of the desktop and tablet toolbar, never on a phone', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    try {
      const { editor } = createMockEditor();
      const onToggle = vi.fn();
      const props = {
        editor: editor as unknown as TiptapEditor,
        onOpenMath: vi.fn(), onOpenImagePicker: vi.fn(),
        showFindReplace: false, onToggleFindReplace: vi.fn(), onOpenLink: vi.fn(),
      };
      const { container, rerender } = render(<MenuBar {...props} titleBar={{ hidden: false, onToggle }} />);
      const fold = screen.getByRole('button', { name: 'Nascondi la barra del titolo' });
      expect(fold.parentElement).toBe(container.querySelector('.editor-toolbar-full'));
      expect(fold.getAttribute('title')).toBe('Nascondi la barra del titolo (Ctrl+Shift+F)');
      fireEvent.click(fold);
      expect(onToggle).toHaveBeenCalledTimes(1);

      rerender(<MenuBar {...props} titleBar={{ hidden: true, onToggle }} />);
      expect(screen.getByRole('button', { name: 'Mostra la barra del titolo' }).classList.contains('is-active')).toBe(true);

      rerender(<MenuBar {...props} />);
      expect(screen.queryByRole('button', { name: /barra del titolo/ })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
