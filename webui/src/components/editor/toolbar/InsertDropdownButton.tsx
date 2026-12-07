import React from 'react';
import { ImagePlus, Sigma, SquarePlay } from 'lucide-react';

export const InsertImageButton = ({ onOpenImagePicker }: { onOpenImagePicker: () => void }) => {
  return (
    <button
      type="button"
      onClick={onOpenImagePicker}
      className="editor-button"
      title="Inserisci immagine"
      aria-label="Inserisci immagine"
    >
      <ImagePlus className="h-4 w-4" aria-hidden="true" />
    </button>
  );
};

export const InsertMathButton = ({ onOpenMath }: { onOpenMath: () => void }) => {
  return (
    <button
      type="button"
      onClick={onOpenMath}
      className="editor-button"
      title="Inserisci formula matematica (LaTeX)"
      aria-label="Inserisci formula matematica"
    >
      <Sigma className="h-4 w-4" aria-hidden="true" />
    </button>
  );
};

// Docs keeps a video as a link; the editor previews YouTube links from its card.
export const InsertYoutubeButton = ({ onOpenLink }: { onOpenLink: () => void }) => {
  return (
    <button
      type="button"
      onClick={onOpenLink}
      className="editor-button"
      title="Inserisci link a un video YouTube"
      aria-label="Inserisci link a un video YouTube"
    >
      <SquarePlay className="h-4 w-4" aria-hidden="true" />
    </button>
  );
};
