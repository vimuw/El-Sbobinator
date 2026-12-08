import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'motion/react';
import { ArrowUpDown, Check } from 'lucide-react';
import { type SortOption, SORT_OPTIONS } from './types';
import { popoverVariants, popoverItemVariants } from '../../motion';

// Menus open like the other popovers but lighter, and their items follow in a quick beat.
const MENU_ITEM_VARIANTS = popoverItemVariants({ step: 0.015 });

interface SortMenuProps {
  sort: SortOption;
  onSortChange: (sort: SortOption) => void;
  options?: { id: SortOption; label: string }[];
}

export function SortMenu({ sort, onSortChange, options = SORT_OPTIONS }: SortMenuProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left?: number; right?: number; opensUp?: boolean } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const computePos = () => {
      if (!buttonRef.current) return;
      const rect = buttonRef.current.getBoundingClientRect();
      const menuHeight = options.length * 36 + 20;
      const spaceBelow = window.innerHeight - rect.bottom - 12;
      const spaceAbove = rect.top - 12;
      const opensUp = spaceBelow < menuHeight && spaceAbove > spaceBelow;

      setPos({
        opensUp,
        top: opensUp ? undefined : rect.bottom + 4,
        bottom: opensUp ? window.innerHeight - rect.top + 4 : undefined,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 245)),
      });
    };
    computePos();
    const rafId = requestAnimationFrame(computePos);
    return () => cancelAnimationFrame(rafId);
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: globalThis.MouseEvent | PointerEvent) => {
      const target = e.target as Node;
      if (buttonRef.current?.contains(target) || dropdownRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        buttonRef.current?.focus();
        return;
      }
      if (!dropdownRef.current) return;
      const items = Array.from(dropdownRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
      if (items.length === 0) return;
      const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        items[(currentIndex + 1 + items.length) % items.length].focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        // From the button (no item focused yet) ArrowUp lands on the last item.
        items[currentIndex <= 0 ? items.length - 1 : currentIndex - 1].focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        items[0].focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        items[items.length - 1].focus();
      }
    };
    const handleClose = () => setOpen(false);
    document.addEventListener('pointerdown', handleOutside, true);
    document.addEventListener('mousedown', handleOutside, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleClose, { capture: true, passive: true });
    window.addEventListener('resize', handleClose, { passive: true });
    return () => {
      document.removeEventListener('pointerdown', handleOutside, true);
      document.removeEventListener('mousedown', handleOutside, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleClose, { capture: true });
      window.removeEventListener('resize', handleClose);
    };
  }, [open]);

  const currentOption = options.find(o => o.id === sort) ?? options[0];

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen(o => !o)}
        className={`filter-chip sort-menu-button w-9 sm:w-[144px] px-0 sm:px-3 gap-1.5 flex items-center justify-center shrink-0 transition-colors${open ? ' is-open' : ''}`}
        style={open ? { color: 'var(--accent-text)', borderColor: 'var(--accent-text)', background: 'var(--accent-subtle)' } : undefined}
        title={`Ordinamento: ${currentOption?.label ?? ''}`}
        aria-label="Cambia ordinamento"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <ArrowUpDown className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span className="hidden sm:inline text-xs font-medium truncate">{currentOption?.label}</span>
      </button>

      {createPortal(
        <AnimatePresence>
          {open && pos && (
            <motion.div
              ref={dropdownRef}
              role="menu"
              aria-label="Ordinamento sbobine"
              className="kebab-panel"
              variants={popoverVariants({ y: pos.opensUp ? 4 : -4 })}
              initial="closed"
              animate="open"
              exit="closed"
              style={{
                transformOrigin: `${pos.opensUp ? 'bottom' : 'top'} ${pos.left !== undefined ? 'left' : 'right'}`,
                position: 'fixed',
                ...(pos.top !== undefined ? { top: pos.top } : { bottom: pos.bottom }),
                ...(pos.left !== undefined ? { left: pos.left } : { right: pos.right }),
                zIndex: 'var(--z-popover)',
                minWidth: 200,
                width: 'max-content',
              }}
              onClick={e => e.stopPropagation()}
            >
              {options.map((opt, index) => {
                const isSelected = sort === opt.id;
                return (
                  <motion.button
                    key={opt.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isSelected}
                    variants={MENU_ITEM_VARIANTS}
                    custom={index}
                    onClick={() => {
                      onSortChange(opt.id);
                      setOpen(false);
                      buttonRef.current?.focus();
                    }}
                    className={`kebab-item ${isSelected ? 'is-active' : ''}`}
                  >
                    <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
                      {isSelected && <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-text)' }} aria-hidden="true" />}
                    </span>
                    <span>{opt.label}</span>
                  </motion.button>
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
