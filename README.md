# El Sbobinator

<p align="center">
  <a href="https://elsbobinator.com"><img src="https://img.shields.io/badge/Apri-elsbobinator.com-2ea44f?style=flat-square" alt="Apri elsbobinator.com" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-PolyForm%20Noncommercial%201.0.0-blue?style=flat-square" alt="License: PolyForm Noncommercial 1.0.0" /></a>
</p>

App web gratuita che trasforma lezioni audio e video in dispense di studio tramite Google Gemini. Si usa dal browser, su computer, tablet e telefono, senza installare niente.

<p align="center">
  <img width="100%" alt="Dimostrazione di El Sbobinator: inserimento della chiave Gemini, una registrazione trascinata nella pagina, l'elaborazione e la sbobina finale nell'editor con il player audio" src="assets/screenshots/demo.gif" />
</p>

---

## Come usarlo

> [!TIP]
> ### [**Apri El Sbobinator → elsbobinator.com**](https://elsbobinator.com)
> Funziona dal browser su computer, tablet e telefono, senza installare nulla, e si aggiorna da sola.

**Requisiti**: un browser aggiornato (Chrome, Edge o Safari), una connessione a internet, una chiave API Google Gemini personale (vedi [Guida Rapida](#guida-rapida)) e almeno 18 anni, come richiedono i termini di Google.

---

## Funzioni Principali

- **Trascrizione e Rielaborazione**: Converte registrazioni audio e video in dispense di studio strutturate, ripulendo il parlato da intercalari e ripetizioni e organizzando i contenuti in capitoli, paragrafi ed elenchi puntati.
- **App gratuita, chiave personale**: Nessun abbonamento all'app e nessun account; utilizzi Google Gemini con la tua API key, con i costi e i limiti del tuo progetto Google.
- **Editor con audio sincronizzato**: Riascolti la lezione con il player (velocità da 0,5x a 3x) mentre correggi la bozza, con supporto per formule scientifiche (LaTeX). Puoi copiare il documento con la formattazione oppure scaricarlo in formato **.docx**.
- **Archivio e Ricerca**: Le sbobine restano nel tuo browser, organizzate in raccolte, con ricerca nel testo di tutte le lezioni. Puoi scaricarne un backup in qualsiasi momento.
- **Salvataggio su Google Drive**: Se vuoi, salvi le sbobine sul tuo Google Drive e le ritrovi sincronizzate su tutti i tuoi dispositivi: computer, tablet e telefono.

---

## Guida Rapida

Inizia a sbobinare in 4 passaggi:

### 1. Ottieni la tua chiave Google Gemini

1. Accedi a [**aistudio.google.com/apikey**](https://aistudio.google.com/apikey) con il tuo account Google.
2. Clicca su **"Create API key"** (oppure *"Get API key"*), seleziona o crea un progetto Google Cloud e conferma.
3. Copia la chiave generata (`AIzaSy...`).

### 2. Inserisci la chiave
Apri [**elsbobinator.com**](https://elsbobinator.com), incolla la chiave nel campo iniziale, spunta la conferma (almeno 18 anni e condizioni d'uso) e clicca su **Salva e inizia**. La chiave resta salvata in questo browser, non cifrata: chi usa il tuo dispositivo con lo stesso browser può vederla.

> [!NOTE]
> **Costi e quote Google**: modelli disponibili, costi e limiti dipendono dal piano del tuo **progetto Google Cloud**, e l'uso della chiave è soggetto ai termini di Google: nello Spazio Economico Europeo, in Svizzera e nel Regno Unito richiedono un progetto con fatturazione attiva.

### 3. Scegli la registrazione e avvia
Trascina il file nella pagina oppure sceglilo dal dispositivo (puoi mettere più registrazioni in coda) e clicca su **Avvia sbobinatura**.
- **Formati supportati**: `.mp3`, `.m4a`, `.aac` (audio) e `.mp4` (video).

### 4. Rivedi ed esporta
Al termine dell'elaborazione apri la lezione nell'editor per riascoltare l'audio e correggere il testo. Usa **Copia documento** per incollarla con la formattazione in un altro editor, oppure **Scarica .docx**: da iPad, telefono o Safari è il modo per portare anche le immagini in Google Docs.

> [!IMPORTANT]
> Le sbobine sono salvate nella memoria del browser: se il browser la svuota le perdi, e su un altro dispositivo non le ritrovi. Ogni tanto scarica un backup (Impostazioni → **Archiviazione**) oppure attiva la sincronizzazione in Impostazioni → **Google Drive**.

---

## Privacy e Architettura dei Dati

- **Nel tuo browser**: Sbobine, raccolte, chiavi API e (se scegli di tenerlo) l'audio delle lezioni restano nella memoria del browser. Non serve un account e lo sviluppatore non riceve né le sbobine, né l'audio, né le chiavi.
- **Google Gemini**: Per trascrivere, il browser invia l'audio e i testi direttamente e in forma cifrata agli endpoint ufficiali di Google Gemini (`generativelanguage.googleapis.com`) con la tua chiave. Nello Spazio Economico Europeo (Italia compresa), in Svizzera e nel Regno Unito i dati sono trattati con le regole del livello a pagamento: Google non usa i contenuti per migliorare i suoi prodotti. Consulta i [Termini Aggiuntivi Gemini API](https://ai.google.dev/gemini-api/terms).
- **Google Drive (facoltativo)**: Se attivi la sincronizzazione, le sbobine vanno dal browser a una cartella nascosta del tuo Drive. Audio e chiavi non vengono sincronizzati.
- **Segnalazioni ed errori**: Allo sviluppatore arrivano quello che mandi con "Segnala un problema" o per email e i report automatici degli errori (senza i testi delle sbobine), che puoi spegnere in Impostazioni → Assistenza.

Tutti i dettagli sono nell'[**informativa sulla privacy**](https://elsbobinator.com/privacy).

---

## Note Legali e Responsabilità d'Uso

El Sbobinator è pensato per l'utilizzo personale a fini di studio da parte di utenti maggiorenni, come richiesto dai termini dell'API Gemini. L'utente è responsabile del rispetto della normativa applicabile, dei regolamenti del proprio ateneo e della tutela dei dati personali.

Per i dettagli completi, le condizioni d'uso e l'esclusione di responsabilità, consulta le [**condizioni d'uso e responsabilità**](https://elsbobinator.com/privacy#condizioni) sul sito.

---

## Licenza

Distribuito con licenza [**PolyForm Noncommercial 1.0.0**](LICENSE): il codice sorgente è pubblico e utilizzabile gratuitamente per scopi **non commerciali** (studio, uso personale, ricerca ed enti non profit). Qualsiasi uso commerciale o vendita del software, anche modificato, non è consentito. Per i dettagli completi, consultare il file [`LICENSE`](LICENSE).

Required Notice: Copyright (c) 2026 vimuw (https://elsbobinator.com)
