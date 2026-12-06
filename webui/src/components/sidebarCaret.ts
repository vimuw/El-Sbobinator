// Geometry for the pointer of a panel opened from a sidebar button: 12×18px on the panel's left
// edge, its tip at `centerFromBottom` px above the panel's bottom.
export const POPOVER_CARET_HEIGHT = 18;

/**
 * How far above the bottom of a panel pinned `panelBottom` px from the viewport's bottom the
 * middle of `anchor` sits, kept `margin` px clear of the panel's rounded corners.
 */
export function caretCenterFromBottom(anchor: Element | null, panelBottom: number, fallback: number, margin = 20): number {
  if (!anchor) return fallback;
  const rect = anchor.getBoundingClientRect();
  if (rect.height === 0) return fallback;
  const center = window.innerHeight - panelBottom - (rect.top + rect.height / 2);
  return Math.max(margin, Math.round(center));
}
