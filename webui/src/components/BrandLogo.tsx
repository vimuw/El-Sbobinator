import { useEffect, useRef, useState } from 'react';
import { motion, useAnimationControls } from 'motion/react';
import './BrandLogo.css';
import { enterTransition } from '../motion';
import { MascotSvg, type MascotMood } from './MascotSvg';

// The app ignores Windows "Riduci animazioni" everywhere (see MotionConfig in App.tsx),
// so the mascot does not consult prefers-reduced-motion either.

let sessionGreetingPlayed = false;

/** Test-only: lets each test start from a fresh app session. */
// eslint-disable-next-line react-refresh/only-export-components
export function resetBrandLogoSessionGreeting() {
  sessionGreetingPlayed = false;
}

interface BrandLogoProps {
  size: 36 | 44 | 48 | 52;
  /** Hop once on mount (setup welcome). */
  welcome?: boolean;
  /** Greet once per app session, not on every re-render or navigation back. */
  greetOncePerSession?: boolean;
  /** Celebratory hop each time this flips to true (a transcription just completed). */
  celebrate?: boolean;
  /** Calm, sparse ambient lens glint when resting on the home screen sidebar. */
  ambient?: boolean;
  /** Distinct greeting style for the main dashboard: hat-tip + hand wave on arrival, rotating hover gestures, and clicks that cycle toast, fiesta, hat flip, gin tonic sip and olé. */
  variant?: 'default' | 'home';
  /** Optional explicit mood override (e.g. empathetic alert pose on setup error). */
  mood?: MascotMood;
  /** Replaces the click greet, e.g. sidebar navigation. */
  onClick?: () => void;
  ariaLabel?: string;
}

const REST = { y: 0, rotate: 0, scaleX: 1, scaleY: 1 };

const HOVER_VARIANTS = ['wave', 'hat-tip', 'clink', 'cool'] as const;
type HoverVariant = (typeof HOVER_VARIANTS)[number];

const HOME_CLICK_CLASSES = ['is-waving', 'is-toasting', 'is-fiesta', 'is-hat-flip', 'is-sipping', 'is-ole'] as const;

function triggerButtonClass(el: HTMLButtonElement | null, className: string) {
  if (!el) return;
  el.classList.remove(...HOME_CLICK_CLASSES);
  // Restart keyframe if clicked repeatedly before the previous animation finished.
  void el.offsetWidth;
  el.classList.add(className);
}

function restartMascotReaction(button: HTMLButtonElement | null) {
  const svg = button?.querySelector('.mascot-svg');
  if (!button || !svg) return;
  svg.classList.remove('is-reacting');
  // Restart keyframes if clicked repeatedly before the previous reaction finished.
  void button.offsetWidth;
  svg.classList.add('is-reacting');
}

export function BrandLogo({
  size,
  welcome = false,
  greetOncePerSession = false,
  celebrate = false,
  ambient = false,
  variant = 'default',
  mood: moodOverride,
  onClick,
  ariaLabel = 'Saluta El Sbobinator',
}: BrandLogoProps) {
  const controls = useAnimationControls();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wasCelebrating = useRef(false);
  const easterEggStepRef = useRef(0);
  const hoverIndexRef = useRef(0);
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const finishedConfettiRef = useRef<Set<EventTarget>>(new Set());
  const [reacting, setReacting] = useState(false);
  const [fiestaBurst, setFiestaBurst] = useState(0);
  const [suppressMoodOverride, setSuppressMoodOverride] = useState(false);
  const [hoverVariant, setHoverVariant] = useState<HoverVariant>('wave');

  useEffect(() => {
    setSuppressMoodOverride(false);
  }, [moodOverride]);

  useEffect(() => {
    const el = buttonRef.current;
    const playEntrance = () => {
      if (variant === 'home') {
        triggerButtonClass(el, 'is-waving');
        return controls.start({
          y: [0, -1, -2, -1, 0],
          rotate: [0, 2, -3.5, -2, 0],
          transition: { duration: 0.95, ease: 'easeInOut' },
        });
      }
      return controls.start({
        y: [0, 0, -size * 0.09, 0, 0],
        rotate: [0, -3, 4, -2, 0],
        scaleX: [1, 1.05, 0.98, 1.03, 1],
        scaleY: [1, 0.94, 1.03, 0.97, 1],
        transition: { duration: 0.5, delay: 0.2, ease: 'easeInOut' },
      });
    };
    if (welcome) {
      void playEntrance();
      return () => {
        el?.classList.remove('is-waving');
        controls.stop();
      };
    }
    if (greetOncePerSession && !sessionGreetingPlayed) {
      sessionGreetingPlayed = true;
      let finished = false;
      void playEntrance().then(() => { finished = true; });
      return () => {
        // Interrupted before it finished (unmount, StrictMode re-run): let it play next time.
        if (!finished) sessionGreetingPlayed = false;
        el?.classList.remove('is-waving');
        controls.stop();
      };
    }
    controls.set(REST);
    return () => {
      el?.classList.remove('is-waving');
      controls.stop();
    };
  }, [controls, size, welcome, greetOncePerSession, variant]);

  useEffect(() => {
    const rising = celebrate && !wasCelebrating.current;
    wasCelebrating.current = celebrate;
    if (!rising) return;
    controls.stop();
    void controls.start({
      y: [0, 0, -size * 0.32, 0, -size * 0.08, 0, 0],
      rotate: [0, -4, 8, -6, 3, -1, 0],
      scaleX: [1, 1.12, 0.94, 1.1, 0.98, 1.02, 1],
      scaleY: [1, 0.86, 1.08, 0.9, 1.03, 0.98, 1],
      transition: { duration: 0.9, ease: 'easeInOut' },
    });
  }, [celebrate, controls, size]);

  // One step per finished visit: hover and focus can overlap (a mouse click focuses the button,
  // a keyboard-focused button can be hovered), so advance only once neither is left. Only the
  // home logo rotates its gestures; every other logo keeps the single wave.
  const advanceHoverVariantAfterVisit = () => {
    if (variant !== 'home' || hoveredRef.current || focusedRef.current) return;
    hoverIndexRef.current = (hoverIndexRef.current + 1) % HOVER_VARIANTS.length;
    setHoverVariant(HOVER_VARIANTS[hoverIndexRef.current]);
  };

  const greet = () => {
    controls.stop();
    // Suppress hover/focus keyframe replays once the click animation finishes while still hovered.
    buttonRef.current?.classList.add('has-clicked');
    if (variant === 'home') {
      setSuppressMoodOverride(true);
      easterEggStepRef.current += 1;
      const step = ((easterEggStepRef.current - 1) % 5) + 1;
      finishedConfettiRef.current.clear();
      if (step === 1) {
        setFiestaBurst(0);
        triggerButtonClass(buttonRef.current, 'is-toasting');
        void controls.start({
          y: [null, 1, -size * 0.1, -1, 0],
          rotate: [null, -2.5, 5, 1.5, 0],
          transition: { duration: 0.92, times: [0, 0.14, 0.36, 0.74, 1], ease: 'easeInOut' },
        });
      } else if (step === 2) {
        triggerButtonClass(buttonRef.current, 'is-fiesta');
        setFiestaBurst(count => count + 1);
        // Body dance and squash live on .mascot-body-stage so confetti stays anchored in space.
        void controls.start({
          y: [null, 0],
          rotate: [null, 0],
          transition: enterTransition(),
        });
      } else if (step === 3) {
        setFiestaBurst(0);
        triggerButtonClass(buttonRef.current, 'is-hat-flip');
        // Body squash-and-catch lives on .mascot-body-stage in sync with the 360° hat flight.
        void controls.start({
          y: [null, 0],
          rotate: [null, 0],
          transition: enterTransition(),
        });
      } else if (step === 4) {
        setFiestaBurst(0);
        triggerButtonClass(buttonRef.current, 'is-sipping');
        void controls.start({
          y: [null, 0.5, 0, 0, -1.5, 0],
          rotate: [null, 0, 0, 0, 0, 0],
          transition: { duration: 1.12, ease: 'easeInOut' },
        });
      } else {
        triggerButtonClass(buttonRef.current, 'is-ole');
        setFiestaBurst(count => count + 1);
        // Double hop lives on .mascot-body-stage so both hops stay in phase and confetti doesn't jolt.
        void controls.start({
          y: [null, 0],
          rotate: [null, 0],
          transition: enterTransition(),
        });
      }
      return;
    }
    if (reacting) {
      restartMascotReaction(buttonRef.current);
    } else {
      setReacting(true);
    }
    void controls.start({
      y: [0, 0, -size * 0.18, 0, 0, 0],
      rotate: [0, -8, 10, -6, 3, 0],
      scaleX: [1, 1.08, 0.97, 1.06, 1, 1],
      scaleY: [1, 0.9, 1.04, 0.94, 1, 1],
      transition: { duration: 0.55, ease: 'easeInOut' },
    });
  };

  const resolvedMood: MascotMood = celebrate
    ? 'celebrate'
    : moodOverride && !suppressMoodOverride
      ? moodOverride
      : ambient
        ? 'sidebar-home'
        : 'idle';

  return (
    <motion.button
      ref={buttonRef}
      type="button"
      className={variant === 'home' ? 'brand-logo is-home' : 'brand-logo'}
      data-hover-variant={variant === 'home' ? hoverVariant : undefined}
      style={{ width: size, height: size }}
      aria-label={ariaLabel}
      onClick={onClick ?? greet}
      onPointerEnter={() => {
        hoveredRef.current = true;
        buttonRef.current?.classList.remove('has-clicked');
      }}
      onPointerLeave={() => {
        hoveredRef.current = false;
        buttonRef.current?.classList.remove('has-clicked');
        advanceHoverVariantAfterVisit();
      }}
      onFocus={() => {
        focusedRef.current = true;
        buttonRef.current?.classList.remove('has-clicked');
      }}
      onBlur={() => {
        focusedRef.current = false;
        advanceHoverVariantAfterVisit();
      }}
      onAnimationEnd={event => {
        if (event.animationName === 'mascot-home-wave') {
          buttonRef.current?.classList.remove('is-waving');
        }
        // mascot-toast-sparkle-4 (180ms delay + 820ms) is the last part of is-toasting to finish.
        // The olé animates it too but ends on mascot-ole-dance, so only the toast releases here.
        if (
          event.animationName === 'mascot-toast-bubble'
          && (event.target as Element | null)?.classList.contains('mascot-toast-sparkle-4')
          && buttonRef.current?.classList.contains('is-toasting')
        ) {
          buttonRef.current?.classList.remove('is-toasting');
          setSuppressMoodOverride(false);
        }
        if (event.animationName === 'mascot-fiesta-dance') {
          buttonRef.current?.classList.remove('is-fiesta');
          setSuppressMoodOverride(false);
        }
        if (event.animationName === 'mascot-hat-flip') {
          buttonRef.current?.classList.remove('is-hat-flip');
          setSuppressMoodOverride(false);
        }
        if (event.animationName === 'mascot-click-sip') {
          buttonRef.current?.classList.remove('is-sipping');
          setSuppressMoodOverride(false);
        }
        if (event.animationName === 'mascot-ole-dance') {
          buttonRef.current?.classList.remove('is-ole');
          setSuppressMoodOverride(false);
        }
        if (event.animationName === 'mascot-confetti-burst' && fiestaBurst > 0) {
          const piece = (event.target as Element | null)?.closest('.mascot-confetti-piece') ?? event.target;
          finishedConfettiRef.current.add(piece);
          const total = buttonRef.current?.querySelectorAll('.mascot-confetti-piece').length ?? 0;
          if (total > 0 && finishedConfettiRef.current.size >= total) {
            finishedConfettiRef.current.clear();
            setFiestaBurst(0);
          }
        }
        // mascot-react-glint (90ms delay + 680ms) is the last part of is-reacting and distinct from hover glint.
        if (event.animationName === 'mascot-react-glint' && reacting) {
          setReacting(false);
        }
      }}
      whileHover={variant === 'home' ? { y: -1 } : { rotate: -3, y: -1 }}
      whileTap={{ scale: 0.95 }}
      transition={enterTransition()}
    >
      <MascotSvg
        mood={resolvedMood}
        confetti={fiestaBurst > 0}
        confettiKey={fiestaBurst}
        reacting={reacting}
        role="img"
        ariaLabel="El Sbobinator"
        animate={controls}
        style={{ transformOrigin: '50% 90%' }}
      />
    </motion.button>
  );
}
