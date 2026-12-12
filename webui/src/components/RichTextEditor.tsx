import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type Editor as TiptapEditor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Color } from '@tiptap/extension-color';
import Underline from '@tiptap/extension-underline';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import FontFamily from '@tiptap/extension-font-family';
import Link from '@tiptap/extension-link';
import { EditorSubscript, EditorSuperscript, EditorScriptCaret } from '../editorScripts';
import { ListTree, X } from 'lucide-react';
import { FloatingImage } from './FloatingImage';
import { type Heading, SearchHighlight, FontSize, CustomHeading, CustomParagraph, CustomHardBreak, MathInline, MathBlock, SmartArrows, extractHeadings, sameHeadings } from '../editorExtensions';
import Typography from '@tiptap/extension-typography';
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
import { MenuBar, type TitleBarToggle } from './EditorToolbar';
import { getWordRangeAtPos, isEditorScrollEvent, isTextStillScroll } from '../editorUtils';
import { EditorBubbleMenu } from './EditorBubbleMenu';
import { FindReplacePanel } from './EditorFindReplace';
import { EditorScrollPercent } from './EditorScrollPercent';
import { useEditorImageDrop } from '../hooks/useEditorImageDrop';
import { useTocScrollSpy } from '../hooks/useTocScrollSpy';
import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { EditorContextMenu } from './EditorContextMenu';
import { EditorLinkCard } from './EditorLinkCard';
import { openDocumentLink } from '../editorLinks';
import { EditorMathComposer } from './EditorMathComposer';
import { handleEditorClipboardEvent } from '../editorSelectionClipboard';
import { EditorPasteStyle } from '../editorPasteStyle';
import { editorFormattingVariables } from '../documentFormatting';
import { EditorDocumentStyle } from '../editorDocumentStyle';
import { EditorListItem, EditorOrderedList } from '../editorLists';
import { EditorReadingColors } from '../editorReadingColors';
import { EditorParagraphTab } from '../editorParagraphTab';
import { EditorBold, EditorTextStyle } from '../editorBold';

export type { Heading };

// Widths of the index column on the left of the page, and of its mirror on the right.
const TOC_CLOSED_WIDTH = 44;
const TOC_OPEN_WIDTH = 260;

interface RichTextEditorProps {
  initialContent?: string;
  /** Signals an edit; the HTML is read lazily through the onEditorReady getter. */
  onChange?: () => void;
  onEditorReady?: (getHtml: () => string) => void;
  initialScrollTop?: number;
  initialSearchTerm?: string;
  onScrollTopChange?: (scrollTop: number) => void;
  onHeadingsChange?: (headings: Heading[]) => void;
  isTocOpen?: boolean;
  onTocToggle?: () => void;
  tocHeadings?: Heading[];
  onScrollToHeading?: (heading: Heading) => void;
  zoomLevel?: number;
  onZoomChange?: (zoomLevel: number) => void;
  /** Height in px of chrome floating over the bottom of the page (the player dock). */
  bottomInset?: number;
  /** Each change opens find and replace once (the phone header menu). */
  findRequest?: number;
  /** Phone: the header's "…" menu offers the zoom, so the toolbar leaves it out. */
  zoomInHeaderMenu?: boolean;
  /** Desktop and tablet: the toolbar's button that folds the page's title bar away. */
  titleBar?: TitleBarToggle;
}

export function RichTextEditor({
  initialContent,
  onChange,
  onEditorReady,
  initialScrollTop,
  initialSearchTerm,
  onScrollTopChange,
  onHeadingsChange,
  isTocOpen = false,
  onTocToggle,
  tocHeadings = [],
  onScrollToHeading,
  zoomLevel,
  onZoomChange,
  bottomInset = 0,
  findRequest = 0,
  zoomInHeaderMenu = false,
  titleBar,
}: RichTextEditorProps) {
  const bottomInsetRef = useRef(bottomInset);
  useEffect(() => { bottomInsetRef.current = bottomInset; }, [bottomInset]);
  const isPhone = usePhoneLayout();
  const [contextMenu, setContextMenu] = React.useState<{ x: number; y: number } | null>(null);
  const [isMathOpen, setIsMathOpen] = useState(false);
  // Each request opens the shared link panel once (Ctrl+K and the context menu).
  const [linkRequest, setLinkRequest] = useState(0);
  const openLinkPanel = React.useCallback(() => setLinkRequest(prev => prev + 1), []);
  const closeMathComposer = React.useCallback(() => setIsMathOpen(false), []);
  const [findMode, setFindMode] = useState<null | 'find' | 'replace'>(initialSearchTerm ? 'find' : null);
  const [findFocusTrigger, setFindFocusTrigger] = useState(0);
  const findModeRef = useRef<null | 'find' | 'replace'>(null);
  useEffect(() => { findModeRef.current = findMode; }, [findMode]);
  const handledFindRequestRef = useRef(findRequest);
  useEffect(() => {
    if (findRequest === handledFindRequestRef.current) return;
    handledFindRequestRef.current = findRequest;
    if (findModeRef.current === 'replace') setFindFocusTrigger(prev => prev + 1);
    else setFindMode('replace');
  }, [findRequest]);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const editorRef = useRef<TiptapEditor | null>(null);
  const initialContentRef = useRef(initialContent);
  const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const lastKnownScrollTopRef = useRef<number>(initialScrollTop ?? 0);
  const hasRestoredScrollRef = useRef(false);
  const onScrollTopChangeRef = useRef(onScrollTopChange);
  useEffect(() => { onScrollTopChangeRef.current = onScrollTopChange; }, [onScrollTopChange]);
  const onHeadingsChangeRef = useRef(onHeadingsChange);
  useEffect(() => { onHeadingsChangeRef.current = onHeadingsChange; }, [onHeadingsChange]);
  const headingsDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const publishedHeadingsRef = useRef<Heading[] | null>(null);
  const publishHeadings = (currentEditor: TiptapEditor) => {
    if (currentEditor.isDestroyed) return;
    try {
      const headings = extractHeadings(currentEditor);
      // Most pauses edit body text: leave the index untouched.
      if (publishedHeadingsRef.current && sameHeadings(publishedHeadingsRef.current, headings)) return;
      publishedHeadingsRef.current = headings;
      onHeadingsChangeRef.current?.(headings);
    } catch (_) {
      // TipTap can briefly retain an editor object with a disposed schema while
      // React StrictMode reconnects effects. The next mounted pass republishes.
    }
  };

  const { activeHeadingId, tocNavRef, tocStickyRef } = useTocScrollSpy({
    tocHeadings,
    scrollContainerRef,
  });

  const {
    insertImageFiles,
    handleDragStart,
    handlePaste,
    handleDrop,
    transformPastedHTML,
  } = useEditorImageDrop({ editorRef });

  const extensions = useMemo(() => [
    // First, as in StarterKit: mark order decides that bold wraps the others.
    EditorBold,
    StarterKit.configure({
      bold: false,
      heading: false,
      paragraph: false,
      link: false,
      underline: false,
      horizontalRule: false,
      orderedList: false,
      listItem: false,
      hardBreak: false,
    }),
    CustomHeading,
    CustomParagraph,
    CustomHardBreak,
    EditorDocumentStyle,
    EditorReadingColors,
    EditorOrderedList,
    EditorListItem,
    EditorParagraphTab,
    FloatingImage,
    EditorTextStyle,
    EditorPasteStyle,
    Color,
    FontFamily.configure({ types: ['textStyle'] }),
    FontSize,
    Underline,
    Highlight.configure({ multicolor: true }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    Link.configure({ openOnClick: false, markdownLinks: true }),
    EditorSubscript,
    EditorSuperscript,
    EditorScriptCaret,
    SearchHighlight,
    Typography,
    MathInline,
    MathBlock,
    SmartArrows,
    Table.configure({
      resizable: true,
    }),
    TableRow,
    TableHeader,
    TableCell,
  ], []);

  const editor = useEditor({
    extensions,
    content: initialContent,
    onCreate: ({ editor }) => {
      if (editor.utils?.getUpdatedPosition) {
        const origGetUpdatedPosition = editor.utils.getUpdatedPosition;
        editor.utils.getUpdatedPosition = (
          pos: Parameters<typeof origGetUpdatedPosition>[0],
          tr: Parameters<typeof origGetUpdatedPosition>[1],
        ) => {
          try {
            return origGetUpdatedPosition(pos, tr);
          } catch (_) {
            return { position: pos, mapResult: null };
          }
        };
      }
    },
    onUpdate: ({ editor }) => {
      // Serializing the whole document here cost ~13 ms per keystroke on long notes.
      onChangeRef.current?.();
      if (headingsDebounceRef.current) clearTimeout(headingsDebounceRef.current);
      headingsDebounceRef.current = setTimeout(() => {
        publishHeadings(editor);
      }, 400);
    },
    editorProps: {
      attributes: {
        // Typography comes from editorTypography.css, not Tailwind's prose classes.
        class: 'tiptap-editor',
        spellcheck: 'false',
        style: editorFormattingVariables(),
      },
      // Read lazily so typing at the end of the document keeps the caret clear of the floating player.
      scrollMargin: {
        top: 5,
        left: 5,
        right: 5,
        get bottom() { return bottomInsetRef.current + 16; },
      },
      handleDoubleClick: (view, pos) => {
        const range = getWordRangeAtPos(view, pos);
        if (range) {
          const tr = view.state.tr.setSelection(
            TextSelection.create(view.state.tr.doc, range.from, range.to),
          );
          view.dispatch(tr);
          return true;
        }
        return false;
      },
      handleDOMEvents: {
        dragstart: (view, event) => handleDragStart(view, event as DragEvent),
        copy: (view, event) => handleEditorClipboardEvent(view, event as ClipboardEvent),
        cut: (view, event) => handleEditorClipboardEvent(view, event as ClipboardEvent, true),
        // As in Docs, Ctrl+click opens a link while a plain click edits it.
        click: (view, event) => {
          const mouse = event as MouseEvent;
          const link = (mouse.target as HTMLElement | null)?.closest?.('a[href]');
          if (!(mouse.ctrlKey || mouse.metaKey) || !link || !view.dom.contains(link)) return false;
          mouse.preventDefault();
          openDocumentLink(link.getAttribute('href')!);
          return true;
        },
      },
      handlePaste: (view, event) => handlePaste(view, event as ClipboardEvent),
      handleDrop: (view, event) => handleDrop(view, event as DragEvent),
      transformPastedHTML,
    },
  }, [extensions]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    // React can reconnect the view after a reopen. Publish the current instance
    // instead of retaining the getter from an earlier create event.
    editorRef.current = editor;
    onEditorReady?.(() => (editorRef.current && !editorRef.current.isDestroyed) ? editorRef.current.getHTML() : '');
  }, [editor, onEditorReady]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const timer = setTimeout(() => {
      if (!editor.isDestroyed) {
        publishHeadings(editor);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [editor]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if ((event.target as HTMLElement | null)?.closest('.editor-context-menu')) return;
      setContextMenu(null);
    };
    const handleScroll = (event: Event) => {
      if ((event.target as HTMLElement | null)?.closest?.('.editor-context-menu')) return;
      const editorDom = editorRef.current && !editorRef.current.isDestroyed ? editorRef.current.view?.dom : null;
      if (!isEditorScrollEvent(event, editorDom)) return;
      setContextMenu(null);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'm'
        && (e.target as HTMLElement | null)?.closest('.editor-shell')
        && !(e.target as HTMLElement).closest('input, textarea, select')) {
        if (!editorRef.current || editorRef.current.isDestroyed) return;
        e.preventDefault();
        setContextMenu(null);
        setIsMathOpen(true);
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k'
        && (e.target as HTMLElement | null)?.closest('.editor-shell')
        && !(e.target as HTMLElement).closest('input, textarea, select')) {
        if (!editorRef.current || editorRef.current.isDestroyed) return;
        e.preventDefault();
        setContextMenu(null);
        openLinkPanel();
      }
      // Ctrl+Shift+F folds the title bar (EditorFullPage), as in Google Docs.
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        if (findModeRef.current) {
          setFindFocusTrigger(prev => prev + 1);
        } else {
          setFindMode('find');
        }
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'h' || e.key === 'H')) {
        e.preventDefault();
        if (findModeRef.current === 'replace') {
          setFindFocusTrigger(prev => prev + 1);
        } else {
          setFindMode('replace');
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.altKey && (e.key === 'o' || e.key === 'O')) {
        e.preventDefault();
        onTocToggle?.();
      }
      if (e.key === 'Escape' && findModeRef.current) { e.stopPropagation(); setFindMode(null); }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onTocToggle, openLinkPanel]);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY });
  };

  useEffect(() => {
    if (initialContentRef.current === initialContent) return;
    initialContentRef.current = initialContent;
    if (!editor || editor.isDestroyed) return;
    try {
      if (initialContent !== editor.getHTML() && !editor.isFocused && editor.isEmpty) {
        editor.commands.setContent(initialContent);
      }
    } catch (_) {
      // The editor schema may already be disposed during a StrictMode reconnect.
    }
  }, [initialContent, editor]);

  useEffect(() => {
    if (hasRestoredScrollRef.current || !scrollContainerRef.current || !editor || !initialScrollTop) return;
    hasRestoredScrollRef.current = true;
    requestAnimationFrame(() => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = initialScrollTop;
        lastKnownScrollTopRef.current = initialScrollTop;
      }
    });
  }, [editor, initialScrollTop]);

  // Adjust scroll on zoom level changes to keep the current viewport content anchored in place
  const prevZoomLevelRef = useRef<number | undefined>(zoomLevel);
  React.useLayoutEffect(() => {
    const prevZoom = prevZoomLevelRef.current;
    prevZoomLevelRef.current = zoomLevel;

    if (prevZoom === undefined || zoomLevel === undefined || prevZoom === zoomLevel) return;

    const container = scrollContainerRef.current;
    if (!container) return;

    const oldRatio = prevZoom / 100;
    const newRatio = zoomLevel / 100;
    const viewportWidth = container.clientWidth;

    // Adjust vertical scroll proportionally so the top visible position is perfectly preserved
    const prevScrollTop = lastKnownScrollTopRef.current;
    if (prevScrollTop > 0) {
      const newScrollTop = Math.round(prevScrollTop * (newRatio / oldRatio));
      container.scrollTop = newScrollTop;
      lastKnownScrollTopRef.current = newScrollTop;
    } else {
      container.scrollTop = 0;
      lastKnownScrollTopRef.current = 0;
    }

    // Adjust horizontal scroll to keep paper centered
    const outer = container.querySelector('.editor-page-outer') as HTMLElement | null;
    if (outer) {
      const contentWidth = outer.scrollWidth;
      if (contentWidth > viewportWidth) {
        container.scrollLeft = Math.max(0, (contentWidth - viewportWidth) / 2);
      } else {
        container.scrollLeft = 0;
      }
    }
  }, [zoomLevel]);

  // The page width follows the editor, never the index, as in Google Docs. On tablet widths the
  // page fits the editor with the index closed (index.css reads --editor-page-fit); opening the
  // index then moves the page right instead of narrowing it and rewrapping the text.
  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const update = () => {
      const outer = container.querySelector<HTMLElement>('.editor-page-outer');
      const style = outer ? getComputedStyle(outer) : null;
      const gutters = style ? (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0) : 0;
      container.style.setProperty('--editor-page-fit', `${Math.max(0, container.clientWidth - gutters - 2 * TOC_CLOSED_WIDTH)}px`);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // When the index opens or closes, or the editor resizes. With the index open the view starts at
  // the left edge, as in Google Docs: the index stays in sight while the page runs past the right
  // edge. With it closed, a page wider than the editor (zoom) is centred.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const adjustScroll = () => {
      const outer = container.querySelector('.editor-page-outer') as HTMLElement;
      const tocCol = container.querySelector('.editor-toc-col') as HTMLElement;
      if (!outer || !tocCol) return;

      const viewportWidth = container.clientWidth;
      const contentWidth = outer.scrollWidth;
      if (contentWidth <= viewportWidth || isTocOpen) {
        container.scrollLeft = 0;
        return;
      }

      const targetLeft = Math.max(0, (contentWidth - viewportWidth) / 2);
      container.scrollLeft = targetLeft;
    };

    adjustScroll();

    // Only a new width moves the page sideways. The dock opening or folding changes the bottom
    // padding, so the box's height: re-centring then threw a page widened by a table to the right.
    let lastWidth = container.clientWidth;
    const resizeObserver = new ResizeObserver(() => {
      if (container.clientWidth === lastWidth) return;
      lastWidth = container.clientWidth;
      adjustScroll();
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
    };
  }, [isTocOpen]);

  return (
    <div className={`editor-shell flex flex-1 min-h-0 w-full flex-col relative ${isTocOpen ? 'editor-toc-open' : ''}`} onContextMenu={handleContextMenu}>
      {editor && <EditorBubbleMenu editor={editor} isContextMenuOpen={Boolean(contextMenu)} />}
      {editor && <EditorLinkCard editor={editor} onEdit={openLinkPanel} />}
      <MenuBar
        editor={editor}
        onOpenImagePicker={() => imageInputRef.current?.click()}
        onOpenMath={() => setIsMathOpen(true)}
        linkRequest={linkRequest}
        onOpenLink={openLinkPanel}
        showFindReplace={findMode !== null}
        onToggleFindReplace={() => setFindMode(p => p ? null : 'find')}
        zoomLevel={zoomLevel}
        onZoomChange={onZoomChange}
        zoomInHeaderMenu={zoomInHeaderMenu}
        titleBar={titleBar}
      />
      {findMode && editor && (
        <FindReplacePanel editor={editor} onClose={() => setFindMode(null)} initialMode={findMode} focusTrigger={findFocusTrigger} initialFindText={initialSearchTerm} />
      )}
      <div
        ref={scrollContainerRef}
        className="editor-page-container flex-1 overflow-y-auto"
        style={{ overflowX: 'auto', paddingBottom: bottomInset, scrollPaddingBottom: bottomInset }}
        onScroll={event => {
          // The page keeping its text still as the phone toolbar shows or goes leaves the menu put.
          if (!isTextStillScroll(event.nativeEvent)) setContextMenu(null);
          if (scrollContainerRef.current) {
            const st = scrollContainerRef.current.scrollTop;
            lastKnownScrollTopRef.current = st;
            onScrollTopChangeRef.current?.(st);
          }
        }}
      >
        <div className="editor-page-outer">
          <div className="editor-toc-col" style={{ width: isTocOpen ? TOC_OPEN_WIDTH : TOC_CLOSED_WIDTH }}>
            <div className="editor-toc-sticky" ref={tocStickyRef}>
              <div className="editor-toc-trigger" aria-hidden={isTocOpen} inert={isTocOpen}>
                <button type="button" className="editor-toc-btn" onClick={onTocToggle} title="Apri indice" aria-label="Apri indice" aria-expanded={isTocOpen}>
                  <ListTree className="w-4 h-4" />
                </button>
              </div>
              <div className="editor-toc-content" aria-hidden={!isTocOpen} inert={!isTocOpen}>
                <div className="editor-toc-header">
                  <span>Indice</span>
                  <button type="button" className="toc-left-close" onClick={onTocToggle} title="Chiudi" aria-label="Chiudi indice">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <nav className="editor-toc-nav" aria-label="Indice del documento" ref={tocNavRef}>
                  {tocHeadings.length === 0 ? (
                    <p className="toc-empty">Nessun titolo</p>
                  ) : (
                    tocHeadings.map(h => (
                      <button
                        key={h.id}
                        className={`toc-item toc-item-h${h.level}${activeHeadingId === h.id ? ' toc-item-active' : ''}`}
                        style={{ paddingLeft: `${(h.level - 1) * 12 + 14}px` }}
                        onClick={() => {
                          onScrollToHeading?.(h);
                          // On a phone the index covers the text: close it to show the heading.
                          if (isPhone) onTocToggle?.();
                        }}
                        title={h.text}
                      >
                        {h.text}
                      </button>
                    ))
                  )}
                </nav>
              </div>
            </div>
          </div>
          <div className="editor-page-center">
            <div className="editor-page" style={zoomLevel !== undefined ? { zoom: zoomLevel / 100 } : undefined}>
              <EditorContent editor={editor} />
            </div>
          </div>
          <div className="editor-toc-spacer" style={{ width: isTocOpen ? TOC_OPEN_WIDTH : TOC_CLOSED_WIDTH }} />
        </div>
      </div>
      <EditorScrollPercent containerRef={scrollContainerRef} />

      <EditorContextMenu
        contextMenu={contextMenu}
        onClose={() => setContextMenu(null)}
        editor={editor}
        onOpenImagePicker={() => imageInputRef.current?.click()}
        // The item advertises Ctrl+H, so it opens the same replace dialog.
        onOpenFind={() => setFindMode('replace')}
        onOpenMath={() => setIsMathOpen(true)}
        onOpenLink={openLinkPanel}
      />
      {isMathOpen && editor && !editor.isDestroyed && (
        <EditorMathComposer editor={editor} onClose={closeMathComposer} />
      )}

      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={event => {
          if (event.target.files?.length) void insertImageFiles(event.target.files);
          event.currentTarget.value = '';
          setContextMenu(null);
        }}
      />
    </div>
  );
}
