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
  /** Distinct greeting style for the main dashboard: hat-tip + hand wave on arrival, cocktail toast on click. */
  variant?: 'default' | 'home';
  /** Replaces the click greet, e.g. sidebar navigation. */
  onClick?: () => void;
  ariaLabel?: string;
}

const REST = { y: 0, rotate: 0, scaleX: 1, scaleY: 1 };

function triggerButtonClass(el: HTMLButtonElement | null, className: string) {
  if (!el) return;
  el.classList.remove('is-waving', 'is-toasting', 'is-fiesta');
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
  onClick,
  ariaLabel = 'Saluta El Sbobinator',
}: BrandLogoProps) {
  const controls = useAnimationControls();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wasCelebrating = useRef(false);
  const easterEggStepRef = useRef(0);
  const finishedConfettiRef = useRef<Set<EventTarget>>(new Set());
  const [reacting, setReacting] = useState(false);
  const [fiestaBurst, setFiestaBurst] = useState(0);

  useEffect(() => {
    const el = buttonRef.current;
    const playEntrance = () => {
      if (variant === 'home') {
        triggerButtonClass(el, 'is-waving');
        return controls.start({
          y: [0, -1, -2.5, -1.5, 0],
          rotate: [0, 2.5, -4, -2.5, 0],
          transition: { duration: 0.9, delay: 0.15, ease: 'easeInOut' },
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

  const greet = () => {
    controls.stop();
    // Suppress hover/focus keyframe replays once the click animation finishes while still hovered.
    buttonRef.current?.classList.add('has-clicked');
    if (variant === 'home') {
      easterEggStepRef.current += 1;
      const isFiesta = easterEggStepRef.current % 2 === 0;
      finishedConfettiRef.current.clear();
      if (isFiesta) {
        triggerButtonClass(buttonRef.current, 'is-fiesta');
        setFiestaBurst(count => count + 1);
        void controls.start({
          y: [0, 1, -size * 0.16, -2, -size * 0.06, 0],
          rotate: [0, -4, 6, -5, 3, 0],
          transition: { duration: 0.92, ease: 'easeInOut' },
        });
      } else {
        setFiestaBurst(0);
        triggerButtonClass(buttonRef.current, 'is-toasting');
        void controls.start({
          y: [0, 1, -size * 0.1, -1, 0],
          rotate: [0, -3, 5, 1.5, 0],
          transition: { duration: 0.88, ease: 'easeInOut' },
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

  const mood: MascotMood = celebrate ? 'celebrate' : ambient ? 'sidebar-home' : 'idle';

  return (
    <motion.button
      ref={buttonRef}
      type="button"
      className={variant === 'home' ? 'brand-logo is-home' : 'brand-logo'}
      style={{ width: size, height: size }}
      aria-label={ariaLabel}
      onClick={onClick ?? greet}
      onPointerEnter={() => buttonRef.current?.classList.remove('has-clicked')}
      onPointerLeave={() => buttonRef.current?.classList.remove('has-clicked')}
      onFocus={() => buttonRef.current?.classList.remove('has-clicked')}
      onAnimationEnd={event => {
        if (event.animationName === 'mascot-home-wave') {
          buttonRef.current?.classList.remove('is-waving');
        }
        // mascot-toast-sparkle-4 (180ms delay + 820ms) is the last part of is-toasting to finish.
        if (
          event.animationName === 'mascot-toast-bubble'
          && (event.target as Element | null)?.classList.contains('mascot-toast-sparkle-4')
        ) {
          buttonRef.current?.classList.remove('is-toasting');
        }
        if (event.animationName === 'mascot-fiesta-dance') {
          buttonRef.current?.classList.remove('is-fiesta');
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
        mood={mood}
        confetti={fiestaBurst > 0}
        reacting={reacting}
        role="img"
        ariaLabel="El Sbobinator"
        animate={controls}
        style={{ transformOrigin: '50% 90%' }}
      />
    </motion.button>
  );
}
