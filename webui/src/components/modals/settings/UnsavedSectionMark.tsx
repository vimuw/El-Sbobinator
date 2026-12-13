// After a section title in Generale (SettingsSectionHeading's adornment): this section holds an
// edit that "Salva e Chiudi" would keep and "Annulla" would drop. The Generale tab and the footer
// say that something is pending; this says which. The same dot leads all three (index.css).
export function UnsavedSectionMark() {
  return (
    <span className="settings-unsaved-mark">
      <span className="settings-unsaved-mark-label">Non salvato</span>
    </span>
  );
}
