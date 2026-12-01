import { Bug, Mail } from 'lucide-react';
import { BUG_REPORT_URL } from '../branding';
import { ExternalLinkIcon } from './ExternalLinkIcon';
import { useReportProblem } from './useReportProblem';

// "Segnala un problema" as a labelled button (Impostazioni → Assistenza); the sidebar has its own
// icon. As an email it is step 2 of a section already titled "Segnala un problema", so it says
// what it opens, with the envelope and the external-link arrow.
export function ReportProblemLink({ className = 'app-button-secondary is-settings-action shrink-0' }: { className?: string }) {
  const { byEmail, openReport, modal } = useReportProblem();

  if (!byEmail) {
    return (
      <>
        <button type="button" className={className} aria-haspopup="dialog" onClick={openReport}>
          <Bug className="w-3.5 h-3.5" aria-hidden="true" />
          Segnala un problema
        </button>
        {modal}
      </>
    );
  }

  return (
    <a
      href={BUG_REPORT_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      onClick={event => {
        event.preventDefault();
        openReport();
      }}
    >
      <Mail className="w-3.5 h-3.5" aria-hidden="true" />
      Apri l’email
      <ExternalLinkIcon />
    </a>
  );
}
