import { useId, useState, type ComponentProps } from 'react';
import { motion } from 'motion/react';
import './MascotSvg.css';

export type MascotMood =
  | 'idle'
  | 'sidebar-home'
  | 'processing'
  | 'transcribing'
  | 'revising'
  | 'waiting'
  | 'celebrate'
  | 'greet'
  | 'alert-warning'
  | 'alert-error';

export type MascotProp = 'cocktail' | 'writing' | 'reading' | 'coffee' | 'none';

interface MascotSvgProps {
  mood?: MascotMood;
  /** Override which prop the right arm holds (defaults from `mood`, useful when pausing mid-phase). */
  prop?: MascotProp;
  /** Burst brand-colored confetti radially from the mascot (used on banner completion). */
  confetti?: boolean;
  /** Key to restart a confetti burst cleanly across repeated celebration clicks. */
  confettiKey?: number;
  /** Play a one-shot part reaction (hat pop + cheers + glint) alongside a hop. */
  reacting?: boolean;
  /** Optional Motion controls for whole-mascot hops (BrandLogo). */
  animate?: ComponentProps<typeof motion.svg>['animate'];
  className?: string;
  role?: 'img';
  ariaLabel?: string;
  ariaHidden?: boolean;
  style?: React.CSSProperties;
}

interface ConfettiPiece {
  id: string;
  kind: 'rect' | 'dot' | 'star';
  x: number;
  y: number;
  dx: number;
  dy: number;
  rot: number;
  color: string;
  delay: string;
}

// Radial burst trajectories in SVG user units, using the Earthy Botanical brand palette.
const CONFETTI_PIECES: ConfettiPiece[] = [
  { id: 'c1', kind: 'rect', x: 118, y: 78, dx: -82, dy: -46, rot: -150, color: '#5aa356', delay: '60ms' },
  { id: 'c2', kind: 'dot', x: 118, y: 76, dx: -60, dy: -66, rot: 90, color: '#c49a3c', delay: '80ms' },
  { id: 'c3', kind: 'rect', x: 118, y: 74, dx: -36, dy: -74, rot: 130, color: '#c3573b', delay: '50ms' },
  { id: 'c4', kind: 'star', x: 120, y: 72, dx: 24, dy: -68, rot: 180, color: '#c49a3c', delay: '70ms' },
  { id: 'c5', kind: 'rect', x: 122, y: 74, dx: 54, dy: -64, rot: 165, color: '#5aa356', delay: '60ms' },
  { id: 'c6', kind: 'dot', x: 124, y: 78, dx: 78, dy: -48, rot: -110, color: '#c3573b', delay: '90ms' },
  { id: 'c7', kind: 'rect', x: 124, y: 86, dx: 92, dy: -28, rot: -140, color: '#e7cd94', delay: '75ms' },
  { id: 'c8', kind: 'dot', x: 126, y: 94, dx: 98, dy: -4, rot: 120, color: '#9bc94d', delay: '100ms' },
  { id: 'c9', kind: 'rect', x: 112, y: 86, dx: -94, dy: -16, rot: 145, color: '#c3573b', delay: '85ms' },
  { id: 'c10', kind: 'dot', x: 112, y: 96, dx: -90, dy: 12, rot: -95, color: '#e7cd94', delay: '105ms' },
  { id: 'c11', kind: 'star', x: 114, y: 80, dx: -86, dy: -34, rot: -160, color: '#d9ab44', delay: '65ms' },
  { id: 'c12', kind: 'rect', x: 122, y: 72, dx: 76, dy: -66, rot: -175, color: '#3d6b3a', delay: '55ms' },
  { id: 'c13', kind: 'dot', x: 118, y: 72, dx: -8, dy: -76, rot: 60, color: '#9bc94d', delay: '75ms' },
  { id: 'c14', kind: 'rect', x: 120, y: 74, dx: 38, dy: -78, rot: 115, color: '#e7cd94', delay: '95ms' },
];

function defaultPropForMood(mood: MascotMood): MascotProp {
  if (mood === 'transcribing') return 'writing';
  if (mood === 'revising' || mood === 'alert-warning') return 'reading';
  if (mood === 'waiting') return 'coffee';
  if (mood === 'alert-error') return 'none';
  return 'cocktail';
}

/**
 * Layered vector version of the El Sbobinator mascot.
 * Each anatomical part lives in its own SVG `<g>` with explicit viewBox-space
 * pivot points so CSS/Motion can animate the sombrero, sunglasses glint,
 * cocktail/writing/reading props, and confetti independently.
 */
export function MascotSvg({
  mood = 'idle',
  prop,
  confetti = false,
  confettiKey = 0,
  reacting = false,
  animate,
  className,
  role,
  ariaLabel,
  ariaHidden,
  style,
}: MascotSvgProps) {
  const uid = useId().replace(/:/g, '');
  const clipArmLeft = `${uid}-arm-l`;
  const clipArmRight = `${uid}-arm-r`;
  const clipArmRightEmpty = `${uid}-arm-r-empty`;
  const clipTorso = `${uid}-torso`;
  const clipCrown = `${uid}-crown`;
  const clipBrim = `${uid}-brim`;
  const clipBrimBand = `${uid}-brim-band`;
  const clipHatFront = `${uid}-hat-front`;
  const clipLenses = `${uid}-lenses`;
  const clipGlass = `${uid}-glass`;
  const clipGlassLiquid = `${uid}-glass-liquid`;
  const clipMug = `${uid}-mug`;
  const gradSteam = `${uid}-steam`;

  const activeProp = prop ?? defaultPropForMood(mood);
  const showSparkles = mood === 'revising';

  // Bridge prop swaps (e.g. coffee ↔ cocktail, writing ↔ reading) with a short blur/scale crossfade
  // instead of an abrupt 0ms unmount/mount snap.
  const [propSwap, setPropSwap] = useState<{ from: MascotProp | null; to: MascotProp; seq: number }>({
    from: null,
    to: activeProp,
    seq: 0,
  });
  if (propSwap.to !== activeProp) {
    setPropSwap({ from: propSwap.to, to: activeProp, seq: propSwap.seq + 1 });
  }

  const renderRightProp = (targetProp: MascotProp, includeTestId: boolean) => {
    if (targetProp === 'coffee') {
      return (
        <g className="mascot-coffee-prop" data-testid={includeTestId ? 'mascot-prop-coffee' : undefined}>
          {/* Soft, airy rising steam wisps */}
          <g className="mascot-steam" aria-hidden="true">
            <path
              className="mascot-steam-wisp mascot-steam-1"
              d="M 183 97 C 180 90 186 84 182 75"
              fill="none"
              stroke={`url(#${gradSteam})`}
              strokeWidth="2.3"
              strokeLinecap="round"
            />
            <path
              className="mascot-steam-wisp mascot-steam-2"
              d="M 192 96 C 196 87 189 80 193 69"
              fill="none"
              stroke={`url(#${gradSteam})`}
              strokeWidth="2.5"
              strokeLinecap="round"
            />
            <path
              className="mascot-steam-wisp mascot-steam-3"
              d="M 201 97 C 198 90 204 84 201 76"
              fill="none"
              stroke={`url(#${gradSteam})`}
              strokeWidth="2.1"
              strokeLinecap="round"
            />
          </g>
          {/* Mug handle */}
          <path
            d="M 210 113 C 221 113 222 132 209 133"
            fill="none"
            stroke="#cfc2ab"
            strokeWidth="5.4"
            strokeLinecap="round"
          />
          <path
            d="M 210 113 C 221 113 222 132 209 133"
            fill="none"
            stroke="#f5efe2"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
          {/* Warm ceramic mug body */}
          <g clipPath={`url(#${clipMug})`}>
            <rect x="170" y="100" width="44" height="50" fill="#f7f2e7" />
            {/* Right-side warm ceramic shadow */}
            <path d="M 197 100 L 214 100 L 214 150 L 193 150 C 197 134 198 118 197 100 Z" fill="#e5dccb" />
            {/* Terracotta brand band around the mug */}
            <rect x="170" y="121" width="44" height="10" fill="#c3573b" />
            <rect x="196" y="121" width="18" height="10" fill="#a6462e" />
            {/* Subtle left highlight strip */}
            <path d="M 176 108 L 177.5 141 L 180.5 142 L 179 108 Z" fill="#ffffff" opacity="0.65" />
            {/* Top rim & rich espresso surface */}
            <ellipse cx="192" cy="106" rx="19.5" ry="4.4" fill="#efe7d8" />
            <ellipse cx="192" cy="106.4" rx="16" ry="3.1" fill="#6d4327" />
            <ellipse cx="189" cy="105.8" rx="6" ry="1.1" fill="#9a6843" opacity="0.7" />
          </g>
        </g>
      );
    }
    if (targetProp === 'cocktail') {
      return (
        <g className="mascot-cocktail" data-testid={includeTestId ? 'mascot-prop-cocktail' : undefined}>
          <g className="mascot-lime">
            <g transform="translate(210, 99)">
              <circle r="14" fill="#558f38" />
              <circle r="11.8" fill="#e6f5b8" />
              <circle r="10.2" fill="#9bc94d" />
              <g stroke="#e6f5b8" strokeWidth="1.35" strokeLinecap="round">
                <line x1="-10" y1="0" x2="10" y2="0" />
                <line x1="0" y1="-10" x2="0" y2="10" />
                <line x1="-7" y1="-7" x2="7" y2="7" />
                <line x1="-7" y1="7" x2="7" y2="-7" />
              </g>
              <circle r="1.8" fill="#e6f5b8" />
            </g>
          </g>

          <g clipPath={`url(#${clipGlass})`}>
            <rect x="170" y="94" width="44" height="56" fill="#dff0f6" />
            <g clipPath={`url(#${clipGlassLiquid})`}>
              <path
                className="mascot-gin-liquid"
                d="M 145 107 C 174 109.2 208 109.2 237 107 L 237 176 L 145 176 Z"
                fill="#c7e0e9"
              />
            </g>
            <g className="mascot-ice-1">
              <g transform="translate(184, 119) rotate(-14)">
                <rect x="-7.2" y="-7.2" width="14.4" height="14.4" rx="3.2" fill="#a8c9d4" />
                <rect x="-6.4" y="-6.4" width="12.2" height="12.2" rx="2.6" fill="#ebf7fb" />
              </g>
            </g>
            <g className="mascot-ice-2">
              <g transform="translate(195, 128) rotate(36)">
                <rect x="-7.2" y="-7.2" width="14.4" height="14.4" rx="3.2" fill="#a8c9d4" />
                <rect x="-6.4" y="-6.4" width="12.2" height="12.2" rx="2.6" fill="#edf8fc" />
              </g>
            </g>
            <path d="M 174 102 L 176 140 L 179 141 L 177 103 Z" fill="#f3fbfe" opacity="0.7" />
            <path d="M 173 139 C 181 144 202 144 210 139 L 210 148 L 173 148 Z" fill="#e5f3f8" />
            <ellipse cx="191.5" cy="99" rx="19.5" ry="3.2" fill="#eaf6fa" />
          </g>

          {/* Sparkles & fizz bubbles around the cocktail for the click toast easter egg */}
          <g className="mascot-toast-sparkles" aria-hidden="true">
            <path
              className="mascot-toast-sparkle mascot-toast-sparkle-1"
              d="M 182 63 L 184.2 68.8 L 190 71 L 184.2 73.2 L 182 79 L 179.8 73.2 L 174 71 L 179.8 68.8 Z"
              fill="#c49a3c"
            />
            <path
              className="mascot-toast-sparkle mascot-toast-sparkle-2"
              d="M 225 68 L 226.8 72.2 L 231 74 L 226.8 75.8 L 225 80 L 223.2 75.8 L 219 74 L 223.2 72.2 Z"
              fill="#d9ab44"
            />
            <circle className="mascot-toast-sparkle mascot-toast-sparkle-3" cx="194" cy="76" r="3.4" fill="#9bc94d" />
            <circle className="mascot-toast-sparkle mascot-toast-sparkle-4" cx="206" cy="66" r="2.6" fill="#5aa356" />
          </g>
        </g>
      );
    }
    if (targetProp === 'writing') {
      return (
        <g className="mascot-writing-prop" data-testid={includeTestId ? 'mascot-prop-writing' : undefined}>
          {/* Warm cream notepad / sbobina sheet cradled cleanly on right arm */}
          <g transform="translate(192, 124) rotate(-6)">
            <rect x="-21" y="-26" width="44" height="56" rx="6" fill="#d9d1c3" />
            <rect x="-23" y="-28" width="44" height="56" rx="6" fill="#fcfaf5" />
            <rect x="-16" y="-20" width="20" height="4.5" rx="2.2" fill="#3d6b3a" />
            <line className="mascot-write-line mascot-write-line-1" x1="-16" y1="-9" x2="13" y2="-9" stroke="#8f9a91" strokeWidth="3.2" strokeLinecap="round" />
            <line className="mascot-write-line mascot-write-line-2" x1="-16" y1="0" x2="11" y2="0" stroke="#8f9a91" strokeWidth="3.2" strokeLinecap="round" />
            <line className="mascot-write-line mascot-write-line-3" x1="-16" y1="9" x2="14" y2="9" stroke="#5aa356" strokeWidth="3.2" strokeLinecap="round" />
            <line className="mascot-write-line mascot-write-line-4" x1="-16" y1="18" x2="4" y2="18" stroke="#c49a3c" strokeWidth="3.2" strokeLinecap="round" />
          </g>
          {/* Warm-gold pencil actively scribbling on the sheet */}
          <g className="mascot-pencil">
            <g transform="translate(212, 126) rotate(36)">
              <rect x="-4.5" y="-26" width="9" height="30" rx="1.5" fill="#d5a541" />
              <rect x="0" y="-26" width="4.5" height="30" fill="#be8f2e" />
              <rect x="-4.5" y="-31" width="9" height="5.5" rx="1" fill="#d8dde0" />
              <path d="M -4.5 -31 L 4.5 -31 L 4.5 -35 C 4.5 -37 2.5 -38.5 0 -38.5 C -2.5 -38.5 -4.5 -37 -4.5 -35 Z" fill="#c3573b" />
              <polygon points="-4.5,4 4.5,4 0,15" fill="#ecd5a4" />
              <polygon points="-1.7,10.8 1.7,10.8 0,15" fill="#232824" />
            </g>
          </g>
        </g>
      );
    }
    if (targetProp === 'reading') {
      return (
        <g className="mascot-reading-prop" data-testid={includeTestId ? 'mascot-prop-reading' : undefined}>
          {/* Open sbobina sheet raised slightly toward eye-level for review */}
          <g transform="translate(194, 118) rotate(-9)">
            <rect x="-22" y="-30" width="46" height="60" rx="6" fill="#d9d1c3" />
            <rect x="-24" y="-32" width="46" height="60" rx="6" fill="#fcfaf5" />
            <path d="M 11 -32 L 22 -21 L 13 -21 C 11.8 -21 11 -21.8 11 -23 Z" fill="#e6dfd2" />
            <rect x="-17" y="-23" width="22" height="4.8" rx="2.4" fill="#3d6b3a" />
            {/* Animated warm-gold highlighter bar scanning down the reviewed lines */}
            <rect className="mascot-read-highlight" x="-19" y="-17" width="36" height="10" rx="3" fill="#c49a3c" opacity="0.26" />
            <line x1="-17" y1="-12" x2="14" y2="-12" stroke="#8f9a91" strokeWidth="3" strokeLinecap="round" />
            <line x1="-17" y1="1" x2="12" y2="1" stroke="#3d6b3a" strokeWidth="3.2" strokeLinecap="round" />
            <line x1="-17" y1="11" x2="14" y2="11" stroke="#8f9a91" strokeWidth="3" strokeLinecap="round" />
            <line x1="-17" y1="20" x2="6" y2="20" stroke="#8f9a91" strokeWidth="3" strokeLinecap="round" />
          </g>
        </g>
      );
    }
    return null;
  };

  const classes = [
    'mascot-svg',
    `mascot-mood-${mood}`,
    reacting ? 'is-reacting' : '',
    className ?? '',
  ].filter(Boolean).join(' ');

  return (
    <motion.svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="12 10 232 232"
      className={classes}
      role={role}
      aria-label={ariaLabel}
      aria-hidden={ariaHidden}
      focusable="false"
      animate={animate}
      style={style}
    >
      <defs>
        <clipPath id={clipArmLeft}>
          <path d="M 81 155 C 69 156 64 146 63 132 C 62 117 55 112 46 112 C 36 112 31 122 31 137 C 31 163 48 184 76 184 L 83 184 Z" />
        </clipPath>
        <clipPath id={clipArmRight}>
          <path d="M 155 149 C 166 147 171 138 173 125 L 199 144 C 194 166 177 177 154 177 Z" />
        </clipPath>
        <clipPath id={clipArmRightEmpty}>
          <path d="M 155 151 C 167 151 173 142 175 128 C 177 115 184 110 193 111 C 202 112 207 122 205 137 C 202 162 185 178 154 178 Z" />
        </clipPath>
        <clipPath id={clipTorso}>
          <path d="M 75 102 C 75 76 92 65 116.5 65 C 141 65 158 76 158 102 C 158 148 153 196 147 230 C 146 235 142 238 136 238 L 97 238 C 91 238 88 235 87 230 C 81 196 75 148 75 102 Z" />
        </clipPath>
        <clipPath id={clipCrown}>
          <path d="M 75 59 C 77 32 86 19 99 19 C 113 19 124 31 131 46 L 75 62 Z" />
        </clipPath>
        <clipPath id={clipBrim}>
          <path d="M 33 88 C 32 74 68 57 110 47 C 153 38 185 39 187 51 C 189 66 170 87 123 99 C 76 110 34 103 33 88 Z" />
        </clipPath>
        <clipPath id={clipBrimBand}>
          <path d="M 33 86 C 46 70 76 58 112 50 C 148 42 174 42 186 49 L 187 58 C 173 51 146 51 113 59 C 79 67 51 79 38 94 Z" />
        </clipPath>
        {/* Clips the front layer of the sombrero above the forehead rim so the full rounded cactus
            dome sits naturally inside the hat at rest and appears whole whenever the hat lifts. */}
        <clipPath id={clipHatFront}>
          <path d="M 20 8 L 204 8 L 204 77 L 157 77 C 156 70 139 68 117 72 C 92 77 70 87 71 96 L 20 112 Z" />
        </clipPath>
        <clipPath id={clipLenses}>
          <path d="M 74 111 C 74 102 84 100 97 100 C 109 100 114 104 113 113 C 111 126 101 136 89 136 C 78 136 74 125 74 111 Z M 120 113 C 119 104 124 100 136 100 C 149 100 159 102 159 111 C 159 125 155 136 144 136 C 132 136 122 126 120 113 Z" />
        </clipPath>
        <clipPath id={clipGlass}>
          <path d="M 171 99 C 171 96 180 95 191.5 95 C 203 95 212 96 212 99 L 210 140 C 209 145 201 148 191.5 148 C 182 148 174 145 173 140 Z" />
        </clipPath>
        <clipPath id={clipGlassLiquid}>
          <path d="M 172.4 97 L 209.6 97 L 207 139 C 206 143 199 145 191 145 C 183 145 176 143 175 139 Z" />
        </clipPath>
        <clipPath id={clipMug}>
          <path d="M 172 106 C 172 103 181 101.5 192 101.5 C 203 101.5 212 103 212 106 L 210 137 C 209 144 201 148 192 148 C 183 148 175 144 174 137 Z" />
        </clipPath>
        <linearGradient id={gradSteam} x1="0" y1="1" x2="0" y2="0">
          <stop offset="0%" stopColor="var(--mascot-steam, #a8a299)" stopOpacity="0" />
          <stop offset="35%" stopColor="var(--mascot-steam, #a8a299)" stopOpacity="0.85" />
          <stop offset="75%" stopColor="var(--mascot-steam, #a8a299)" stopOpacity="0.55" />
          <stop offset="100%" stopColor="var(--mascot-steam, #a8a299)" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Celebratory confetti burst behind & around the mascot */}
      {confetti && (
        <g key={confettiKey} className="mascot-confetti" data-testid="mascot-confetti" aria-hidden="true">
          {CONFETTI_PIECES.map(piece => (
            <g
              key={piece.id}
              className="mascot-confetti-piece"
              style={{
                transformOrigin: `${piece.x}px ${piece.y}px`,
                ['--cf-dx' as string]: `${piece.dx}px`,
                ['--cf-dy' as string]: `${piece.dy}px`,
                ['--cf-rot' as string]: `${piece.rot}deg`,
                ['--cf-delay' as string]: piece.delay,
              }}
            >
              {piece.kind === 'rect' && (
                <rect x={piece.x - 5} y={piece.y - 2.5} width="10" height="5" rx="2" fill={piece.color} />
              )}
              {piece.kind === 'dot' && (
                <circle cx={piece.x} cy={piece.y} r="3.8" fill={piece.color} />
              )}
              {piece.kind === 'star' && (
                <path
                  d={`M ${piece.x} ${piece.y - 6.5} L ${piece.x + 2} ${piece.y - 2} L ${piece.x + 6.5} ${piece.y} L ${piece.x + 2} ${piece.y + 2} L ${piece.x} ${piece.y + 6.5} L ${piece.x - 2} ${piece.y + 2} L ${piece.x - 6.5} ${piece.y} L ${piece.x - 2} ${piece.y - 2} Z`}
                  fill={piece.color}
                />
              )}
            </g>
          ))}
        </g>
      )}

      {/* Inner body stage so loop moods never fight outer Motion transforms */}
      <g className="mascot-body-stage">
        {/* 1. Sombrero back layer (underside opening sits behind the cactus head) */}
        <g className="mascot-sombrero mascot-sombrero-back">
          <g clipPath={`url(#${clipBrim})`}>
            <rect x="30" y="36" width="160" height="76" fill="#e7cd94" />
            <path d="M 140 40 C 137 59 124 72 98 81 L 190 88 L 190 38 Z" fill="#d5a541" />
            <path d="M 52 99 C 52 86 82 73 118 66 C 151 60 175 63 177 73 C 178 85 154 98 119 104 C 82 110 52 108 52 99 Z" fill="#ae7e2c" />
            <path d="M 71 96 C 70 87 92 77 117 72 C 139 68 156 70 157 77 C 158 84 140 94 118 98 C 93 103 72 102 71 96 Z" fill="#594617" />
          </g>
        </g>

        {/* 2. Left cactus arm */}
        <g className="mascot-arm-left">
          <g clipPath={`url(#${clipArmLeft})`}>
            <rect x="28" y="108" width="58" height="80" fill="#46763f" />
            <path d="M 41 110 C 37 129 38 156 62 172 C 70 177 77 178 84 178 L 84 166 C 71 166 56 158 51 140 C 48 128 49 117 51 110 Z" fill="#59a251" />
            <path d="M 30 138 C 32 166 50 185 83 185 L 83 175 C 58 175 41 160 36 135 Z" fill="#2d572a" />
            <path d="M 73 153 C 77 154 80 154 83 153 L 83 164 C 76 164 72 160 71 155 Z" fill="#2d572a" />
          </g>
        </g>

        {/* 3. Right cactus arm (stays behind torso so the shoulder seam tucks cleanly; its held prop
            renders in front of the face below using the same .mascot-arm-right transform pivot). */}
        <g className="mascot-arm-right">
          {activeProp === 'none' ? (
            <g clipPath={`url(#${clipArmRightEmpty})`} data-testid="mascot-prop-none">
              <rect x="150" y="108" width="58" height="74" fill="#46763f" />
              <path d="M 193 110 C 197 128 195 154 173 168 C 166 172 160 173 153 173 L 153 162 C 166 162 179 154 184 137 C 187 126 186 116 184 110 Z" fill="#59a251" />
              <path d="M 206 135 C 203 163 185 180 153 180 L 153 170 C 177 170 193 156 199 133 Z" fill="#294f26" />
            </g>
          ) : (
            <g clipPath={`url(#${clipArmRight})`}>
              <rect x="150" y="122" width="52" height="58" fill="#46763f" />
              <path d="M 154 156 C 168 155 177 146 181 131 L 190 137 C 185 154 173 164 154 166 Z" fill="#59a251" />
              <path d="M 154 166 C 174 165 186 154 192 140 L 201 144 C 195 167 177 178 154 178 Z" fill="#294f26" />
            </g>
          )}
        </g>

        {/* 4. Main cactus torso (full rounded saguaro dome + secret side flower under the sombrero) */}
        <g className="mascot-torso">
          <g clipPath={`url(#${clipTorso})`}>
            <rect x="72" y="58" width="90" height="184" fill="#4b7d42" />
            <path d="M 93 60 C 90 116 91 182 95 240 L 107 240 C 103 182 102 116 104 60 Z" fill="#59a251" />
            <path d="M 129 60 C 132 116 131 182 128 240 L 140 240 C 143 182 145 116 142 60 Z" fill="#59a251" />
            <path d="M 145 60 L 160 60 L 160 240 L 135 240 C 142 188 147 128 145 60 Z" fill="#2a5227" />
            <path d="M 146 128 C 145 184 128 220 98 224 C 89 225 84 221 80 216 L 80 242 L 158 242 L 158 128 Z" fill="#254c23" opacity="0.45" />
            <path className="mascot-hat-shadow" d="M 73 84 C 98 73 128 69 160 69 L 160 85 C 130 85 98 92 73 102 Z" fill="#1e4624" opacity="0.62" />
          </g>
          {/* Hidden beneath the resting sombrero; side cactus flower pops up when the hat lifts */}
          <g className="mascot-crown-hair" aria-hidden="true">
            {/* Jaunty 4-lobed coral-terracotta cactus flower perched on the upper-left curve of the dome */}
            <g className="mascot-crown-flower" transform="translate(95, 69) rotate(-36)">
              <path
                d="M -10.5 0.5 C -14.5 -2 -14.5 -8 -10 -9.5 C -7.5 -10.2 -5.5 -8.5 -4.8 -6.8 C -5.5 -10 -3 -13 0.2 -12.8 C 3.4 -12.6 5.2 -9.5 4.4 -6.8 C 5.5 -9 8.2 -10.2 10.6 -9 C 14.2 -7 14 -1.5 10 0.8 C 5.5 3.2 -6 3 -10.5 0.5 Z"
                fill="#e2675a"
              />
              <g stroke="#fdf6e7" strokeWidth="1.5" strokeLinecap="round">
                <line x1="-8.5" y1="-5" x2="-5.5" y2="-3.2" />
                <line x1="-2.2" y1="-9" x2="-1.6" y2="-5.8" />
                <line x1="2.4" y1="-8.5" x2="1.6" y2="-5.5" />
                <line x1="8.2" y1="-4.8" x2="5.4" y2="-3.2" />
                <line x1="-2.5" y1="-2" x2="0" y2="-1.2" />
                <line x1="2.8" y1="-1.8" x2="4.2" y2="-0.8" />
              </g>
            </g>
          </g>
        </g>

        {/* 4b. Sombrero front layer (crown + upper brim lip sit in front of the cactus dome;
            during a 360° flip, the underside copy fades in so the airborne hat stays one solid piece) */}
        <g className="mascot-sombrero mascot-sombrero-front" aria-hidden="true">
          <g className="mascot-sombrero-flip-under" clipPath={`url(#${clipBrim})`}>
            <rect x="30" y="36" width="160" height="76" fill="#e7cd94" />
            <path d="M 140 40 C 137 59 124 72 98 81 L 190 88 L 190 38 Z" fill="#d5a541" />
            <path d="M 52 99 C 52 86 82 73 118 66 C 151 60 175 63 177 73 C 178 85 154 98 119 104 C 82 110 52 108 52 99 Z" fill="#ae7e2c" />
            <path d="M 71 96 C 70 87 92 77 117 72 C 139 68 156 70 157 77 C 158 84 140 94 118 98 C 93 103 72 102 71 96 Z" fill="#594617" />
          </g>
          <g clipPath={`url(#${clipHatFront})`}>
            <g clipPath={`url(#${clipBrim})`}>
              <rect x="30" y="36" width="160" height="76" fill="#e7cd94" />
              <path d="M 140 40 C 137 59 124 72 98 81 L 190 88 L 190 38 Z" fill="#d5a541" />

              {/* Geometric zig-zag band along the brim in the Earthy Botanical palette */}
              <g clipPath={`url(#${clipBrimBand})`}>
                <rect x="30" y="38" width="160" height="62" fill="#386239" />
                <path
                  d="M 32 92 L 48 73 L 58 84 L 74 64 L 84 74 L 101 55 L 111 65 L 129 48 L 139 58 L 157 44 L 167 54 L 186 44 L 190 62 L 32 98 Z"
                  fill="#c3573b"
                />
                <path
                  d="M 32 92 L 48 73 L 58 84 L 74 64 L 84 74 L 101 55 L 111 65 L 129 48 L 139 58 L 157 44 L 167 54 L 186 44"
                  fill="none"
                  stroke="#e8c362"
                  strokeWidth="2.6"
                  strokeLinejoin="round"
                />
                <path d="M 139 38 L 190 38 L 190 66 L 126 66 Z" fill="#2a1f0a" opacity="0.14" />
              </g>
              {/* Subtle dark botanical trim along upper brim edge */}
              <path
                d="M 33 88 C 32 74 68 57 110 47 C 153 38 185 39 187 51"
                fill="none"
                stroke="#2d5529"
                strokeWidth="2.4"
                strokeLinecap="round"
                opacity="0.72"
              />
            </g>

            <g clipPath={`url(#${clipCrown})`}>
              <rect x="72" y="16" width="64" height="48" fill="#e7cd92" />
              <path d="M 97 16 L 136 16 L 136 58 L 116 58 C 111 40 105 27 97 16 Z" fill="#d5a53f" />
              <g transform="rotate(-17 104 45)">
                <rect x="64" y="36.5" width="76" height="4.8" fill="#386239" />
                <rect x="64" y="41.3" width="76" height="2.8" fill="#e5be57" />
                <rect x="64" y="44.1" width="76" height="5.4" fill="#c3573b" />
                <rect x="108" y="36.5" width="32" height="4.8" fill="#294c2a" />
                <rect x="108" y="41.3" width="32" height="2.8" fill="#c49a3c" />
                <rect x="108" y="44.1" width="32" height="5.4" fill="#a6462e" />
              </g>
            </g>
          </g>
        </g>

        {/* 5. Face: smile + aviator sunglasses */}
        <g className="mascot-face">
          <path
            className="mascot-smile-rest"
            d="M 108.5 132.5 Q 117 141.5 125.5 132.5"
            fill="none"
            stroke="#254923"
            strokeWidth="4.2"
            strokeLinecap="round"
          />
          <path
            className="mascot-smile-open"
            d="M 107 131.5 Q 117 145.5 127 131.5 Z"
            fill="#254923"
            stroke="#254923"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path
            className="mascot-smile-pause"
            d="M 110.5 136 Q 117 138.2 123.5 135.5"
            fill="none"
            stroke="#254923"
            strokeWidth="3.8"
            strokeLinecap="round"
          />

          <g className="mascot-shades">
            <rect x="70.5" y="111.5" width="5" height="4.5" rx="2.2" fill="#222723" />
            <rect x="157.5" y="111.5" width="5" height="4.5" rx="2.2" fill="#222723" />
            <rect x="105" y="101.5" width="23" height="2.6" rx="1.3" fill="#222723" />
            <path d="M 111 110.5 Q 116.5 106.5 122 110.5" fill="none" stroke="#222723" strokeWidth="3.0" strokeLinecap="round" />
            <path
              d="M 74 111 C 74 102 84 100 97 100 C 109 100 114 104 113 113 C 111 126 101 136 89 136 C 78 136 74 125 74 111 Z M 120 113 C 119 104 124 100 136 100 C 149 100 159 102 159 111 C 159 125 155 136 144 136 C 132 136 122 126 120 113 Z"
              fill="#232824"
            />
            <g clipPath={`url(#${clipLenses})`}>
              <polygon points="75,127 99,100 105,100 81,127" fill="#5b6966" opacity="0.72" />
              <polygon points="122,127 146,100 152,100 128,127" fill="#5b6966" opacity="0.72" />
              <g className="mascot-shades-glint">
                <polygon points="34,142 66,94 80,94 48,142" fill="#ffffff" opacity="0.52" />
                <polygon points="54,142 86,94 92,94 60,142" fill="#ffffff" opacity="0.26" />
              </g>
            </g>
          </g>
        </g>

        {/* 5b. Phase-specific right-hand prop rendered in front of torso, sombrero, and face so
            raising or sipping the glass never clips behind the cactus head. */}
        <g className="mascot-arm-right mascot-arm-right-prop">
          {propSwap.from && propSwap.from !== activeProp && propSwap.from !== 'none' && (
            <g
              key={`exit-${propSwap.seq}`}
              className="mascot-prop-layer is-exiting"
              aria-hidden="true"
              onAnimationEnd={event => {
                if (event.animationName === 'mascot-prop-exit') {
                  setPropSwap(curr => (curr.seq === propSwap.seq ? { ...curr, from: null } : curr));
                }
              }}
            >
              {renderRightProp(propSwap.from, false)}
            </g>
          )}
          {activeProp !== 'none' && (
            <g
              key={`enter-${propSwap.seq}`}
              className={propSwap.seq > 0 ? 'mascot-prop-layer is-entering' : 'mascot-prop-layer'}
            >
              {renderRightProp(activeProp, true)}
            </g>
          )}
        </g>

        {/* Warm-gold polish sparkles around the sbobina during revision */}
        {showSparkles && (
          <g className="mascot-sparkles" aria-hidden="true">
            <path
              className="mascot-sparkle-1"
              d="M 168 63 L 170.5 69.5 L 177 72 L 170.5 74.5 L 168 81 L 165.5 74.5 L 159 72 L 165.5 69.5 Z"
              fill="#c49a3c"
            />
            <path
              className="mascot-sparkle-2"
              d="M 224 72 L 225.8 76.2 L 230 78 L 225.8 79.8 L 224 84 L 222.2 79.8 L 218 78 L 222.2 76.2 Z"
              fill="#d9ab44"
            />
            <circle className="mascot-sparkle-3" cx="229" cy="108" r="3" fill="#5aa356" />
          </g>
        )}
      </g>
    </motion.svg>
  );
}
