import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'motion/react';
import { Check, ChevronRight, MoreVertical } from 'lucide-react';
import { popoverVariants, popoverItemVariants } from '../motion';
import { isTextStillScroll } from '../editorUtils';

export type KebabMenuItem =
  | {
      label: string;
      icon?: React.ReactNode;
      danger?: boolean;
      disabled?: boolean;
      onClick?: () => void;
      children?: KebabMenuItem[];
      checked?: boolean;
    }
  | { separator: true };

interface KebabMenuProps {
  items: KebabMenuItem[];
  align?: 'left' | 'right';
  buttonClassName?: string;
  ariaLabel?: string;
  title?: string;
  /** Replaces the three dots, e.g. "+" for an insert menu. */
  icon?: React.ReactNode;
  /** A line of plain text above the items, such as a title the header had to cut. */
  heading?: string;
}

interface DropdownPos {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  maxHeight?: number;
  opensUp?: boolean;
}

interface SubmenuPos {
  top: number;
  left?: number;
  right?: number;
  maxHeight: number;
  opensLeft: boolean;
}

// Menus open like the other popovers but lighter, and their items follow in a quick beat.
// Submenus open on hover, so their items appear with the frame.
const MENU_ITEM_VARIANTS = popoverItemVariants({ step: 0.015 });

export function KebabMenu({ items, align = 'right', buttonClassName, ariaLabel, title, icon, heading }: KebabMenuProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<DropdownPos | null>(null);
  const [activeSubmenuIndex, setActiveSubmenuIndex] = useState<number | null>(null);
  const [submenuPos, setSubmenuPos] = useState<SubmenuPos | null>(null);

  const buttonRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const openSubmenuTimerRef = useRef<ReturnType<typeof setTimeout>>(null);
  const closeSubmenuTimerRef = useRef<ReturnType<typeof setTimeout>>(null);

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;

    const computePos = () => {
      if (!buttonRef.current) return;
      const rect = buttonRef.current.getBoundingClientRect();
      const menuHeight = dropdownRef.current
        ? dropdownRef.current.offsetHeight
        : items.reduce((acc, item) => acc + ('separator' in item ? 5 : 36), 8);

      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const spaceAbove = rect.top - 12;

      const opensUp = spaceBelow < menuHeight && spaceAbove > spaceBelow;
      const maxHeight = Math.max(120, opensUp ? spaceAbove : spaceBelow);

      const newPos: DropdownPos = {
        maxHeight,
        opensUp,
      };

      if (opensUp) {
        newPos.bottom = Math.max(8, window.innerHeight - rect.top + 4);
      } else {
        newPos.top = Math.max(8, rect.bottom + 4);
      }

      const edgePad = 8;
      const menuWidth = dropdownRef.current ? dropdownRef.current.offsetWidth : 184;

      if (align === 'right') {
        if (rect.right - menuWidth < edgePad) {
          newPos.left = edgePad;
        } else {
          newPos.right = Math.max(edgePad, window.innerWidth - rect.right);
        }
      } else {
        if (rect.left + menuWidth > window.innerWidth - edgePad) {
          newPos.right = edgePad;
        } else {
          newPos.left = Math.max(edgePad, rect.left);
        }
      }

      setPos(newPos);
    };

    computePos();
    const rafId = requestAnimationFrame(computePos);
    return () => cancelAnimationFrame(rafId);
  }, [open, items, align]);

  // Compute submenu positioning whenever activeSubmenuIndex changes
  useLayoutEffect(() => {
    if (activeSubmenuIndex === null || !dropdownRef.current) {
      setSubmenuPos(null);
      return;
    }
    const itemEl = itemRefs.current[activeSubmenuIndex];
    if (!itemEl) return;

    const computeSubmenu = () => {
      if (!itemEl || !dropdownRef.current) return;
      const itemRect = itemEl.getBoundingClientRect();
      const parentRect = dropdownRef.current.getBoundingClientRect();

      const spaceRight = window.innerWidth - parentRect.right - 8;
      const spaceLeft = parentRect.left - 8;

      const opensLeft = spaceRight < 220 && spaceLeft >= spaceRight;
      // A phone has room on neither side: the submenu opens under its item, over the menu.
      const overlaps = spaceRight < 200 && spaceLeft < 200;

      let left: number | undefined;
      let right: number | undefined;

      if (overlaps) {
        right = Math.max(8, window.innerWidth - parentRect.right);
      } else if (opensLeft) {
        right = Math.max(8, window.innerWidth - parentRect.left + 4);
      } else {
        left = Math.max(8, parentRect.right + 4);
      }

      const maxHeight = Math.min(280, Math.max(120, window.innerHeight - 24));
      const anchorTop = overlaps ? itemRect.bottom + 4 : itemRect.top - 4;
      const top = Math.max(8, Math.min(anchorTop, window.innerHeight - maxHeight - 12));

      setSubmenuPos({ top, left, right, maxHeight, opensLeft });
    };

    computeSubmenu();
    const rafId = requestAnimationFrame(computeSubmenu);
    return () => cancelAnimationFrame(rafId);
  }, [activeSubmenuIndex, align]);

  useEffect(() => {
    if (!open) {
      setActiveSubmenuIndex(null);
      itemRefs.current = [];
      return;
    }
    const handleOutside = (e: MouseEvent | PointerEvent) => {
      const target = e.target as Node;
      if (buttonRef.current && buttonRef.current.contains(target)) return;
      if (dropdownRef.current && dropdownRef.current.contains(target)) return;
      if (submenuRef.current && submenuRef.current.contains(target)) return;
      setOpen(false);
      setActiveSubmenuIndex(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (activeSubmenuIndex !== null) {
          setActiveSubmenuIndex(null);
        } else {
          setOpen(false);
        }
      }
    };
    const handleScroll = (e: Event) => {
      const target = e.target;
      if (
        target instanceof Node &&
        (dropdownRef.current?.contains(target) || submenuRef.current?.contains(target))
      ) {
        return;
      }
      // The editor page scrolling as the phone toolbar shows or goes leaves everything in place.
      if (isTextStillScroll(e)) return;
      setOpen(false);
      setActiveSubmenuIndex(null);
    };
    const handleResize = () => {
      setOpen(false);
      setActiveSubmenuIndex(null);
    };

    document.addEventListener('pointerdown', handleOutside, true);
    document.addEventListener('mousedown', handleOutside, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    window.addEventListener('resize', handleResize, { passive: true });

    return () => {
      document.removeEventListener('pointerdown', handleOutside, true);
      document.removeEventListener('mousedown', handleOutside, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, { capture: true });
      window.removeEventListener('resize', handleResize);
      if (openSubmenuTimerRef.current) clearTimeout(openSubmenuTimerRef.current);
      if (closeSubmenuTimerRef.current) clearTimeout(closeSubmenuTimerRef.current);
    };
  }, [open, activeSubmenuIndex]);

  const handleItemMouseEnter = (index: number, hasChildren: boolean) => {
    if (closeSubmenuTimerRef.current) {
      clearTimeout(closeSubmenuTimerRef.current);
      closeSubmenuTimerRef.current = null;
    }
    const item = items[index];
    if (item && !('separator' in item) && item.disabled) {
      if (activeSubmenuIndex !== null) {
        closeSubmenuTimerRef.current = setTimeout(() => {
          setActiveSubmenuIndex(null);
        }, 120);
      }
      return;
    }
    if (hasChildren) {
      if (openSubmenuTimerRef.current) clearTimeout(openSubmenuTimerRef.current);
      openSubmenuTimerRef.current = setTimeout(() => {
        setActiveSubmenuIndex(index);
      }, 50);
    } else {
      if (openSubmenuTimerRef.current) {
        clearTimeout(openSubmenuTimerRef.current);
        openSubmenuTimerRef.current = null;
      }
      if (activeSubmenuIndex !== null) {
        closeSubmenuTimerRef.current = setTimeout(() => {
          setActiveSubmenuIndex(null);
        }, 120);
      }
    }
  };

  const handleItemMouseLeave = () => {
    if (openSubmenuTimerRef.current) {
      clearTimeout(openSubmenuTimerRef.current);
      openSubmenuTimerRef.current = null;
    }
    if (activeSubmenuIndex !== null) {
      closeSubmenuTimerRef.current = setTimeout(() => {
        setActiveSubmenuIndex(null);
      }, 180);
    }
  };

  const handleSubmenuMouseEnter = () => {
    if (closeSubmenuTimerRef.current) {
      clearTimeout(closeSubmenuTimerRef.current);
      closeSubmenuTimerRef.current = null;
    }
  };

  const handleSubmenuMouseLeave = () => {
    if (closeSubmenuTimerRef.current) clearTimeout(closeSubmenuTimerRef.current);
    closeSubmenuTimerRef.current = setTimeout(() => {
      setActiveSubmenuIndex(null);
    }, 180);
  };

  const opensUp = pos?.opensUp ?? false;
  const activeItem = activeSubmenuIndex !== null ? items[activeSubmenuIndex] : null;
  const activeChildren = activeItem && 'children' in activeItem ? activeItem.children : null;

  return (
    <>
      <button
        ref={buttonRef}
        onClick={e => {
          e.stopPropagation();
          setOpen(v => !v);
        }}
        onPointerDown={e => e.stopPropagation()}
        onMouseDown={e => e.stopPropagation()}
        className={`icon-button compact-icon-button ${buttonClassName ?? ''}`.trim()}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 4,
          background: open ? 'var(--sidebar-active-bg)' : undefined,
          color: open ? 'var(--text-primary)' : 'var(--text-secondary)',
          borderRadius: 'var(--radius-lg)',
          cursor: 'pointer',
        }}
        aria-label={ariaLabel || 'Altre opzioni'}
        title={title || ariaLabel || 'Altre opzioni'}
      >
        {icon ?? <MoreVertical className="w-4 h-4" />}
      </button>

      {createPortal(
        <AnimatePresence>
          {open && pos && (
            <motion.div
              key="kebab-dropdown"
              ref={dropdownRef}
              className="kebab-panel"
              variants={popoverVariants({ y: opensUp ? 4 : -4 })}
              initial="closed"
              animate="open"
              exit="closed"
              style={{
                transformOrigin: `${opensUp ? 'bottom' : 'top'} ${pos.right !== undefined ? 'right' : 'left'}`,
                position: 'fixed',
                ...(pos.top !== undefined ? { top: pos.top } : { bottom: pos.bottom }),
                ...(pos.right !== undefined ? { right: pos.right } : { left: pos.left }),
                maxHeight: pos.maxHeight,
                overflowY: 'auto',
                zIndex: 'var(--z-popover)',
                minWidth: 210,
              }}
              onClick={e => e.stopPropagation()}
            >
              {heading && <div className="kebab-heading">{heading}</div>}
              {items.map((item, i) => {
                if ('separator' in item) {
                  return <div key={`sep-${i}`} className="kebab-separator" />;
                }
                const hasChildren = Boolean(item.children && item.children.length > 0);
                const isSubmenuActive = activeSubmenuIndex === i;

                return (
                  <motion.button
                    key={`item-${i}-${item.label}`}
                    // Disabled items keep their dimmed opacity, so they appear with the frame.
                    variants={item.disabled ? undefined : MENU_ITEM_VARIANTS}
                    custom={i}
                    ref={el => {
                      itemRefs.current[i] = el;
                    }}
                    disabled={item.disabled}
                    aria-haspopup={hasChildren ? 'true' : undefined}
                    aria-expanded={hasChildren ? isSubmenuActive : undefined}
                    title={item.label}
                    onMouseEnter={() => handleItemMouseEnter(i, hasChildren)}
                    onMouseLeave={handleItemMouseLeave}
                    onClick={e => {
                      e.stopPropagation();
                      if (item.disabled) return;
                      if (hasChildren) {
                        if (openSubmenuTimerRef.current) clearTimeout(openSubmenuTimerRef.current);
                        if (closeSubmenuTimerRef.current) clearTimeout(closeSubmenuTimerRef.current);
                        setActiveSubmenuIndex(prev => (prev === i ? null : i));
                      } else {
                        item.onClick?.();
                        setOpen(false);
                        setActiveSubmenuIndex(null);
                        buttonRef.current?.focus();
                      }
                    }}
                    className={`kebab-item ${item.danger ? 'is-danger' : ''} ${isSubmenuActive ? 'is-active' : ''}`.trim()}
                    style={item.disabled ? { opacity: 0.4, cursor: 'default' } : undefined}
                  >
                    {item.icon && <span className="shrink-0 w-4 h-4 flex items-center justify-center">{item.icon}</span>}
                    <span className="truncate flex-1">{item.label}</span>
                    {item.checked && (
                      <Check className="w-3.5 h-3.5 shrink-0 ml-2 text-[var(--accent-text)]" />
                    )}
                    {hasChildren && (
                      <ChevronRight className="w-3.5 h-3.5 shrink-0 ml-2 opacity-60" />
                    )}
                  </motion.button>
                );
              })}
            </motion.div>
          )}

          {open && activeChildren && activeChildren.length > 0 && submenuPos && (
            <motion.div
              key="kebab-submenu"
              ref={submenuRef}
              variants={popoverVariants({ x: submenuPos.opensLeft ? 4 : -4, scale: 0.96 })}
              initial="closed"
              animate="open"
              exit="closed"
              onMouseEnter={handleSubmenuMouseEnter}
              onMouseLeave={handleSubmenuMouseLeave}
              className="kebab-panel app-scroll"
              style={{
                transformOrigin: `${submenuPos.opensLeft ? 'right' : 'left'} top`,
                position: 'fixed',
                top: submenuPos.top,
                ...(submenuPos.right !== undefined ? { right: submenuPos.right } : { left: submenuPos.left }),
                maxHeight: submenuPos.maxHeight,
                overflowY: 'auto',
                zIndex: 'calc(var(--z-popover) + 1)',
                minWidth: 200,
                maxWidth: 280,
              }}
              onClick={e => e.stopPropagation()}
            >
              {activeChildren.map((child, j) => {
                if ('separator' in child) {
                  return <div key={`subsep-${j}`} className="kebab-separator" />;
                }
                return (
                  <button
                    key={`subitem-${j}-${child.label}`}
                    title={child.label}
                    disabled={child.disabled}
                    onClick={e => {
                      e.stopPropagation();
                      if (child.disabled) return;
                      child.onClick?.();
                      setOpen(false);
                      setActiveSubmenuIndex(null);
                      buttonRef.current?.focus();
                    }}
                    className={`kebab-item ${child.danger ? 'is-danger' : ''}`.trim()}
                    style={child.disabled ? { opacity: 0.4, cursor: 'default' } : undefined}
                  >
                    {child.icon && <span className="shrink-0 w-4 h-4 flex items-center justify-center">{child.icon}</span>}
                    <span className="truncate flex-1">{child.label}</span>
                    {child.checked && (
                      <Check className="w-3.5 h-3.5 shrink-0 ml-2 text-[var(--accent-text)]" />
                    )}
                  </button>
                );
              })}
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
