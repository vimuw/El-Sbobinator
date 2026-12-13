import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchiveSession } from '../bridge';

const controls = vi.hoisted(() => ({
  start: vi.fn(() => Promise.resolve()),
  stop: vi.fn(),
  set: vi.fn(),
}));

// Real controls (motion subscribes to them), with the animation calls spied.
vi.mock('motion/react', async importOriginal => {
  const actual = await importOriginal<typeof import('motion/react')>();
  return {
    ...actual,
    useAnimationControls: () => Object.assign(actual.useAnimationControls(), controls),
  };
});

import { BrandLogo, resetBrandLogoSessionGreeting } from './BrandLogo';
import { NavSidebar } from './NavSidebar';
import { WelcomeDashboard } from './WelcomeDashboard';

const session: ArchiveSession = {
  name: 'lezione.mp3',
  completed_at_iso: new Date().toISOString(),
  html_path: '/path/to/lezione.html',
  effective_model: 'gemini-1.5-flash-latest',
  input_path: '/path/to/lezione.mp3',
  session_dir: '/sessions/abc',
  duration_sec: 3600,
};

function renderSidebar(overrides: Partial<Parameters<typeof NavSidebar>[0]> = {}) {
  const props = {
    activePage: 'archive' as const,
    setActivePage: vi.fn(),
    apiReady: true,
    bridgeDelayed: false,
    hasApiKey: true,
    isApiKeyValid: true,
    appState: 'idle' as const,
    themeMode: 'light' as const,
    setThemeMode: vi.fn(),
    showConsole: false,
    setShowConsole: vi.fn(),
    setIsSettingsOpen: vi.fn(),
    hasPendingUpdate: false,
    consoleDisabled: false,
    unreadNotificationsCount: 0,
    isNotificationsOpen: false,
    setIsNotificationsOpen: vi.fn(),
    shakeBell: false,
    ...overrides,
  };
  return { props, ...render(<NavSidebar {...props} />) };
}

const flush = () => act(async () => {});

// jsdom lacks window.AnimationEvent, so react-dom binds onAnimationEnd to webkitAnimationEnd
// and new Event() ignores animationName unless assigned explicitly.
function dispatchAnimationEnd(target: Element, animationName: string) {
  const type = 'AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd';
  fireEvent(target, Object.assign(new Event(type, { bubbles: true }), { animationName }));
}

describe('BrandLogo', () => {
  beforeEach(() => {
    resetBrandLogoSessionGreeting();
    controls.start.mockClear();
    controls.stop.mockClear();
    controls.set.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sidebar logo navigates to the Dashboard instead of greeting', () => {
    const { props } = renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: 'Vai alla Dashboard' }));
    expect(props.setActivePage).toHaveBeenCalledWith('queue');
    expect(controls.start).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Saluta El Sbobinator' })).toBeNull();
  });

  it('greets once per app session when the dashboard says Bentornato', async () => {
    const first = render(<WelcomeDashboard archiveSessions={[session]} />);
    expect(screen.getByText('Bentornato')).toBeTruthy();
    expect(controls.start).toHaveBeenCalledTimes(1);
    first.rerender(<WelcomeDashboard archiveSessions={[session, { ...session, session_dir: '/sessions/def' }]} />);
    await flush();
    first.unmount();

    render(<WelcomeDashboard archiveSessions={[session]} />);
    await flush();
    expect(controls.start).toHaveBeenCalledTimes(1);
  });

  it('replays the greeting if it was interrupted before finishing', async () => {
    controls.start.mockImplementationOnce(() => new Promise(() => {}));
    const first = render(<WelcomeDashboard archiveSessions={[session]} />);
    first.unmount();
    render(<WelcomeDashboard archiveSessions={[session]} />);
    await flush();
    expect(controls.start).toHaveBeenCalledTimes(2);
  });

  it('does not greet first-time users on the Benvenuto heading', () => {
    render(<WelcomeDashboard archiveSessions={[]} />);
    expect(controls.start).not.toHaveBeenCalled();
  });

  it('dashboard heading logo keeps the click greet easter egg', () => {
    render(<WelcomeDashboard archiveSessions={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Saluta El Sbobinator' }));
    expect(controls.start).toHaveBeenCalledTimes(1);
  });

  it('celebrates once when a transcription completes', () => {
    const { props, rerender } = renderSidebar();
    expect(controls.start).not.toHaveBeenCalled();
    rerender(<NavSidebar {...props} completionFlash />);
    expect(controls.start).toHaveBeenCalledTimes(1);
    const celebration = (controls.start.mock.calls[0] as unknown as [{ y: number[] }])[0];
    expect(Math.min(...celebration.y)).toBeLessThan(-36 * 0.3);
    rerender(<NavSidebar {...props} completionFlash />);
    rerender(<NavSidebar {...props} completionFlash={false} />);
    expect(controls.start).toHaveBeenCalledTimes(1);
    rerender(<NavSidebar {...props} completionFlash />);
    expect(controls.start).toHaveBeenCalledTimes(2);
  });

  it('ignores Windows reduced motion like the rest of the app', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    render(<BrandLogo size={52} welcome />);
    expect(controls.start).toHaveBeenCalledTimes(1);
  });

  it('activates subtle sidebar-home ambient mood only on idle Dashboard', () => {
    const { props, rerender } = renderSidebar({ activePage: 'queue', appState: 'idle' });
    const getSvg = () => screen.getByRole('img', { name: 'El Sbobinator' });
    expect(getSvg().classList.contains('mascot-mood-sidebar-home')).toBe(true);

    rerender(<NavSidebar {...props} activePage="archive" appState="idle" />);
    expect(getSvg().classList.contains('mascot-mood-sidebar-home')).toBe(false);

    rerender(<NavSidebar {...props} activePage="queue" appState="processing" />);
    expect(getSvg().classList.contains('mascot-mood-sidebar-home')).toBe(false);
  });

  it('uses distinct wave on dashboard arrival and cycles through all five easter eggs on click', () => {
    render(<WelcomeDashboard archiveSessions={[session]} />);
    const button = screen.getByRole('button', { name: 'Saluta El Sbobinator' });
    const svg = screen.getByRole('img', { name: 'El Sbobinator' });
    expect(button.classList.contains('is-home')).toBe(true);
    expect(button.classList.contains('is-waving')).toBe(true);

    // 1st click: hat-toss + cocktail cin-cin with sparkles
    fireEvent.click(button);
    expect(button.classList.contains('is-toasting')).toBe(true);
    expect(button.classList.contains('is-waving')).toBe(false);
    expect(screen.queryByTestId('mascot-confetti')).toBeNull();

    // 2nd click: fiesta dance + confetti burst
    fireEvent.click(button);
    expect(button.classList.contains('is-fiesta')).toBe(true);
    expect(button.classList.contains('is-toasting')).toBe(false);
    expect(screen.getByTestId('mascot-confetti')).toBeTruthy();

    // 3rd click: 360° sombrero flip & catch
    fireEvent.click(button);
    expect(button.classList.contains('is-hat-flip')).toBe(true);
    expect(button.classList.contains('is-fiesta')).toBe(false);
    expect(screen.queryByTestId('mascot-confetti')).toBeNull();
    dispatchAnimationEnd(svg.querySelector('.mascot-sombrero')!, 'mascot-hat-flip');
    expect(button.classList.contains('is-hat-flip')).toBe(false);

    // 4th click: refreshing gin tonic sip (keeps cocktail in hand, in front of the face, clears on mascot-click-sip)
    fireEvent.click(button);
    expect(button.classList.contains('is-sipping')).toBe(true);
    const cocktailProp = screen.getByTestId('mascot-prop-cocktail');
    expect(cocktailProp).toBeTruthy();
    expect(cocktailProp.querySelector('.mascot-gin-liquid')).toBeTruthy();
    expect(svg.querySelector('.mascot-face')!.compareDocumentPosition(cocktailProp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId('mascot-prop-coffee')).toBeNull();
    dispatchAnimationEnd(svg.querySelector('.mascot-arm-right')!, 'mascot-click-sip');
    expect(button.classList.contains('is-sipping')).toBe(false);
    expect(screen.getByTestId('mascot-prop-cocktail')).toBeTruthy();

    // 5th click: super-fiesta Olé + confetti burst
    fireEvent.click(button);
    expect(button.classList.contains('is-ole')).toBe(true);
    expect(screen.getByTestId('mascot-confetti')).toBeTruthy();
    dispatchAnimationEnd(svg.querySelector('.mascot-body-stage')!, 'mascot-ole-dance');
    expect(button.classList.contains('is-ole')).toBe(false);

    // 6th click wraps back to toast
    fireEvent.click(button);
    expect(button.classList.contains('is-toasting')).toBe(true);
  });

  it('cycles through the four hover variants across visits without flickering on enter', () => {
    render(<BrandLogo size={48} variant="home" />);
    const button = screen.getByRole('button', { name: 'Saluta El Sbobinator' });
    expect(button.getAttribute('data-hover-variant')).toBe('wave');

    fireEvent.pointerEnter(button);
    expect(button.getAttribute('data-hover-variant')).toBe('wave');
    fireEvent.pointerLeave(button);
    expect(button.getAttribute('data-hover-variant')).toBe('hat-tip');

    fireEvent.pointerEnter(button);
    fireEvent.pointerLeave(button);
    expect(button.getAttribute('data-hover-variant')).toBe('clink');

    fireEvent.pointerEnter(button);
    fireEvent.pointerLeave(button);
    expect(button.getAttribute('data-hover-variant')).toBe('cool');

    fireEvent.blur(button);
    expect(button.getAttribute('data-hover-variant')).toBe('wave');
  });

  it('keeps the single wave on a non-home logo such as the sidebar one', () => {
    render(<BrandLogo size={36} onClick={() => {}} ariaLabel="Vai alla Dashboard" />);
    const button = screen.getByRole('button', { name: 'Vai alla Dashboard' });
    expect(button.hasAttribute('data-hover-variant')).toBe(false);

    for (let visit = 0; visit < 3; visit += 1) {
      fireEvent.pointerEnter(button);
      fireEvent.pointerLeave(button);
      fireEvent.focus(button);
      fireEvent.blur(button);
    }
    expect(button.hasAttribute('data-hover-variant')).toBe(false);
  });

  it('advances one hover variant when a clicked mascot is left and then loses focus', () => {
    render(<BrandLogo size={48} variant="home" />);
    const button = screen.getByRole('button', { name: 'Saluta El Sbobinator' });

    // A mouse click focuses the button: the visit lasts until both hover and focus are gone.
    fireEvent.pointerEnter(button);
    act(() => button.focus());
    fireEvent.pointerLeave(button);
    expect(button.getAttribute('data-hover-variant')).toBe('wave');

    act(() => button.blur());
    expect(button.getAttribute('data-hover-variant')).toBe('hat-tip');

    // The next visit shows the next gesture, so none is skipped.
    fireEvent.pointerEnter(button);
    fireEvent.pointerLeave(button);
    expect(button.getAttribute('data-hover-variant')).toBe('clink');
  });

  it('keeps the focus gesture while the pointer passes over a keyboard-focused mascot', () => {
    render(<BrandLogo size={48} variant="home" />);
    const button = screen.getByRole('button', { name: 'Saluta El Sbobinator' });

    act(() => button.focus());
    fireEvent.pointerEnter(button);
    fireEvent.pointerLeave(button);
    expect(button.getAttribute('data-hover-variant')).toBe('wave');

    fireEvent.pointerEnter(button);
    fireEvent.pointerLeave(button);
    expect(button.getAttribute('data-hover-variant')).toBe('wave');

    act(() => button.blur());
    expect(button.getAttribute('data-hover-variant')).toBe('hat-tip');
  });

  it('temporarily suspends an explicit error mood while a home click easter egg plays', () => {
    render(<BrandLogo size={52} variant="home" mood="alert-error" />);
    const button = screen.getByRole('button', { name: 'Saluta El Sbobinator' });
    const svg = screen.getByRole('img', { name: 'El Sbobinator' });
    expect(svg.classList.contains('mascot-mood-alert-error')).toBe(true);
    expect(screen.getByTestId('mascot-prop-none')).toBeTruthy();

    fireEvent.click(button);
    expect(svg.classList.contains('mascot-mood-alert-error')).toBe(false);
    expect(screen.getByTestId('mascot-prop-cocktail')).toBeTruthy();

    dispatchAnimationEnd(svg.querySelector('.mascot-toast-sparkle-4')!, 'mascot-toast-bubble');
    expect(svg.classList.contains('mascot-mood-alert-error')).toBe(true);
    expect(screen.getByTestId('mascot-prop-none')).toBeTruthy();
  });

  it('keeps an explicit error mood suspended until the olé dance ends, not its earlier sparkle', () => {
    render(<BrandLogo size={52} variant="home" mood="alert-error" />);
    const button = screen.getByRole('button', { name: 'Saluta El Sbobinator' });
    const svg = screen.getByRole('img', { name: 'El Sbobinator' });

    // The fifth click plays the olé, which also animates sparkle 4 with mascot-toast-bubble.
    for (let click = 0; click < 5; click += 1) fireEvent.click(button);
    expect(button.classList.contains('is-ole')).toBe(true);
    expect(svg.classList.contains('mascot-mood-alert-error')).toBe(false);

    dispatchAnimationEnd(svg.querySelector('.mascot-toast-sparkle-4')!, 'mascot-toast-bubble');
    expect(svg.classList.contains('mascot-mood-alert-error')).toBe(false);

    dispatchAnimationEnd(svg.querySelector('.mascot-body-stage')!, 'mascot-ole-dance');
    expect(svg.classList.contains('mascot-mood-alert-error')).toBe(true);
  });

  it('keeps default click reaction active until its lens glint ends, ignoring hover and earlier parts', () => {
    render(<BrandLogo size={52} />);
    const button = screen.getByRole('button', { name: 'Saluta El Sbobinator' });
    const svg = screen.getByRole('img', { name: 'El Sbobinator' });

    fireEvent.click(button);
    expect(svg.classList.contains('is-reacting')).toBe(true);

    // Hover and shorter reaction animations finishing must not abort the reaction early.
    dispatchAnimationEnd(svg.querySelector('.mascot-arm-left')!, 'mascot-hover-wave');
    dispatchAnimationEnd(svg.querySelector('.mascot-shades-glint')!, 'mascot-glint-sweep');
    dispatchAnimationEnd(svg.querySelector('.mascot-sombrero')!, 'mascot-hat-pop');
    dispatchAnimationEnd(svg.querySelector('.mascot-arm-right')!, 'mascot-cheers-pop');
    expect(svg.classList.contains('is-reacting')).toBe(true);

    // Only the reaction's own glint completion clears is-reacting.
    dispatchAnimationEnd(svg.querySelector('.mascot-shades-glint')!, 'mascot-react-glint');
    expect(svg.classList.contains('is-reacting')).toBe(false);
  });

  it('restarts the default click reaction across a reflow on rapid repeat clicks', () => {
    render(<BrandLogo size={52} />);
    const button = screen.getByRole('button', { name: 'Saluta El Sbobinator' });
    const svg = screen.getByRole('img', { name: 'El Sbobinator' });

    fireEvent.click(button);
    expect(svg.classList.contains('is-reacting')).toBe(true);
    expect(controls.start).toHaveBeenCalledTimes(1);

    // Observe whether is-reacting is removed before a forced reflow and re-applied.
    let reactingDuringReflow: boolean | null = null;
    const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    Object.defineProperty(button, 'offsetWidth', {
      configurable: true,
      get() {
        reactingDuringReflow = svg.classList.contains('is-reacting');
        return originalOffsetWidth?.get?.call(this) ?? 52;
      },
    });
    const originalGetBCR = svg.getBoundingClientRect.bind(svg);
    vi.spyOn(svg, 'getBoundingClientRect').mockImplementation(() => {
      reactingDuringReflow = svg.classList.contains('is-reacting');
      return originalGetBCR();
    });

    // Second click before mascot-react-glint finishes must restart both the hop and SVG reaction.
    fireEvent.click(button);
    expect(controls.stop).toHaveBeenCalledTimes(2);
    expect(controls.start).toHaveBeenCalledTimes(2);
    expect(reactingDuringReflow).toBe(false);
    expect(svg.classList.contains('is-reacting')).toBe(true);
    expect(button.classList.contains('has-clicked')).toBe(true);

    // Finishing the restarted glint still clears is-reacting without clearing has-clicked.
    dispatchAnimationEnd(svg.querySelector('.mascot-shades-glint')!, 'mascot-react-glint');
    expect(svg.classList.contains('is-reacting')).toBe(false);
    expect(button.classList.contains('has-clicked')).toBe(true);
  });

  it('keeps home toast and fiesta confetti active until their final staggered parts finish', () => {
    render(<BrandLogo size={48} variant="home" />);
    const button = screen.getByRole('button', { name: 'Saluta El Sbobinator' });
    const svg = screen.getByRole('img', { name: 'El Sbobinator' });

    // Odd click: toast — glint (760ms), arm raise (920ms), earlier bubble (920ms) and sparkle (950ms) finish before sparkle-4 (1000ms).
    fireEvent.click(button);
    expect(button.classList.contains('is-toasting')).toBe(true);
    dispatchAnimationEnd(svg.querySelector('.mascot-shades-glint')!, 'mascot-toast-glint');
    dispatchAnimationEnd(svg.querySelector('.mascot-arm-right')!, 'mascot-toast-raise');
    dispatchAnimationEnd(svg.querySelector('.mascot-toast-sparkle-3')!, 'mascot-toast-bubble');
    dispatchAnimationEnd(svg.querySelector('.mascot-toast-sparkle-2')!, 'mascot-toast-pop');
    expect(button.classList.contains('is-toasting')).toBe(true);

    dispatchAnimationEnd(svg.querySelector('.mascot-toast-sparkle-4')!, 'mascot-toast-bubble');
    expect(button.classList.contains('is-toasting')).toBe(false);

    // Even click: fiesta — glint (800ms) ends before body dance (980ms), and confetti stays mounted until every piece finishes.
    fireEvent.click(button);
    expect(button.classList.contains('is-fiesta')).toBe(true);
    const pieces = Array.from(svg.querySelectorAll('.mascot-confetti-piece'));
    expect(pieces.length).toBeGreaterThan(1);

    dispatchAnimationEnd(svg.querySelector('.mascot-shades-glint')!, 'mascot-fiesta-glint');
    expect(button.classList.contains('is-fiesta')).toBe(true);

    dispatchAnimationEnd(svg.querySelector('.mascot-body-stage')!, 'mascot-fiesta-dance');
    expect(button.classList.contains('is-fiesta')).toBe(false);
    expect(screen.getByTestId('mascot-confetti')).toBeTruthy();

    dispatchAnimationEnd(pieces[0], 'mascot-confetti-burst');
    expect(screen.getByTestId('mascot-confetti')).toBeTruthy();

    for (const piece of pieces.slice(1, -1)) {
      dispatchAnimationEnd(piece, 'mascot-confetti-burst');
    }
    expect(screen.getByTestId('mascot-confetti')).toBeTruthy();

    dispatchAnimationEnd(pieces[pieces.length - 1], 'mascot-confetti-burst');
    expect(screen.queryByTestId('mascot-confetti')).toBeNull();
  });

  it('suppresses hover and focus keyframe replays after a click until pointer leaves, re-enters, or refocuses', () => {
    const { unmount } = render(<BrandLogo size={48} variant="home" />);
    const homeButton = screen.getByRole('button', { name: 'Saluta El Sbobinator' });
    const homeSvg = screen.getByRole('img', { name: 'El Sbobinator' });

    expect(homeButton.classList.contains('has-clicked')).toBe(false);

    // Hover and click: has-clicked stays set even after the toast animation finishes.
    fireEvent.pointerEnter(homeButton);
    fireEvent.click(homeButton);
    expect(homeButton.classList.contains('is-toasting')).toBe(true);
    expect(homeButton.classList.contains('has-clicked')).toBe(true);

    dispatchAnimationEnd(homeSvg.querySelector('.mascot-toast-sparkle-4')!, 'mascot-toast-bubble');
    expect(homeButton.classList.contains('is-toasting')).toBe(false);
    expect(homeButton.classList.contains('has-clicked')).toBe(true);

    // Leaving the mascot re-arms hover animations for the next visit.
    fireEvent.pointerLeave(homeButton);
    expect(homeButton.classList.contains('has-clicked')).toBe(false);

    // Keyboard click while pointer is outside: re-entering with the pointer or refocusing clears has-clicked.
    fireEvent.click(homeButton);
    expect(homeButton.classList.contains('has-clicked')).toBe(true);
    fireEvent.pointerEnter(homeButton);
    expect(homeButton.classList.contains('has-clicked')).toBe(false);

    fireEvent.click(homeButton);
    expect(homeButton.classList.contains('has-clicked')).toBe(true);
    fireEvent.focus(homeButton);
    expect(homeButton.classList.contains('has-clicked')).toBe(false);

    unmount();

    // Default variant keeps has-clicked active when is-reacting ends while still hovered.
    render(<BrandLogo size={52} />);
    const defaultButton = screen.getByRole('button', { name: 'Saluta El Sbobinator' });
    const defaultSvg = screen.getByRole('img', { name: 'El Sbobinator' });

    fireEvent.pointerEnter(defaultButton);
    fireEvent.click(defaultButton);
    expect(defaultSvg.classList.contains('is-reacting')).toBe(true);
    expect(defaultButton.classList.contains('has-clicked')).toBe(true);

    dispatchAnimationEnd(defaultSvg.querySelector('.mascot-shades-glint')!, 'mascot-react-glint');
    expect(defaultSvg.classList.contains('is-reacting')).toBe(false);
    expect(defaultButton.classList.contains('has-clicked')).toBe(true);

    fireEvent.pointerLeave(defaultButton);
    expect(defaultButton.classList.contains('has-clicked')).toBe(false);
  });
});
