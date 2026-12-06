import type React from 'react';
import { EyeOff, MonitorSmartphone, ShieldCheck } from 'lucide-react';

// Why to link, the same in Impostazioni → Google Drive and in the sidebar's Google Drive menu,
// which has no way to those settings and so says all they say before linking.
export const DRIVE_LINK_REASONS: Array<[React.ElementType, string]> = [
  [MonitorSmartphone, 'le ritrovi sugli altri dispositivi'],
  [ShieldCheck, 'se il browser le cancella, restano su Drive'],
  [EyeOff, 'in una cartella nascosta che vede solo l’app'],
];

/** What the sync leaves out, in the sidebar menu; "Cosa va su Drive" says it at length. */
export const DRIVE_STAYS_HERE = 'audio e chiavi API restano in questo browser';
