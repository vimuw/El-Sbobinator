# Banco della revisione (fase 2)

Confronta la revisione con limiti di sezione diversi (oggi 22 000 caratteri) su testi di fase 1 veri, senza rifare la fase 1. La richiesta a Gemini è quella dell'app: stesse sezioni (`buildRevisionSections`, che non taglia una sezione vicino alla giunzione tra due blocchi audio), stessa pulizia locale, stesso `PROMPT_REVISIONE`, stessa temperatura. Il banco li importa dal codice dell'app, quindi se l'app cambia cambia anche lui.

Le risposte salvate prima di questo cambio di sezioni (fino al 30 novembre 2026 le sezioni venivano da `buildMacroBlocks`, anche accanto alle giunzioni) non corrispondono più al testo inviato: il controllo sull'hash le scarta e `run` richiede di nuovo a Gemini le sezioni cambiate. Quelle rimaste uguali restano valide.

Tutto resta in `webui/.bench/revision/` (escluso da git: contiene il testo delle lezioni).

## Uso (da `webui/`)

```powershell
npm run bench:revision -- list       # sessioni del desktop con testo di fase 1
npm run bench:revision -- prepare    # copia 6 lezioni (alternando le materie) nel banco
npm run bench:revision -- plan       # sezioni, giunzioni spezzate e richieste: nessuna chiamata
$env:GEMINI_API_KEYS = "chiave1,chiave2"
npm run bench:revision -- run --yes  # invia le revisioni mancanti
npm run bench:revision -- report     # scrive report.md e report.json
npm run bench:revision -- style      # linguaggio della fase 1: frasi lunghe, stile nominale (anche --from export.json)
```

## Lezioni dall'app web (Gemini 3.6)

I testi di fase 1 delle sbobine finite restano nel browser in cui le hai fatte, finché non le rigeneri o non le elimini dall'archivio. La sbobina scaricata e il backup .zip non bastano: contengono solo il testo già revisionato.

1. Su https://elsbobinator.com apri la console (F12 → Console), incolla `export-web.js` e premi Invio. Lo script legge soltanto, scarica `sbobine-fase1.json` e mostra l'elenco delle sbobine trovate.
2. `npm run bench:revision -- list --from <percorso>\sbobine-fase1.json`
3. `npm run bench:revision -- prepare --from <percorso>\sbobine-fase1.json`: anche qui sceglie 6 lezioni alternando le materie, oppure quelle indicate con `--pick`.

Le lezioni web hanno il suffisso `-web` e portano con sé la revisione fatta dall'app, che nel report diventa la riga di riferimento per il loro modello.

Opzioni: `--limits 22000,35000,45000`, `--runs 2`, `--model <id>` (predefinito: quello dell'app), `--only slug,slug`, `--pick slug,slug` (per `prepare`), `--gap 13` (secondi tra le richieste, per stare sotto 5 al minuto).

## Provare un altro prompt

`--prompt <file.md>` sostituisce `PROMPT_REVISIONE` con il testo del file, solo nel banco. Le risposte vanno in una cartella a parte (`results/<modello>--<nome del file>`) e il report in `report-<nome del file>.md`. Le risposte con il prompt dell'app restano dove sono. Se modifichi il file, le risposte salvate con la versione precedente non valgono più e `run` le rifà.

Esempio con `prompts/conservativa.md`: toglie solo i doppioni veri e chiede esplicitamente di tenere esempi, sinonimi e incisi. Un giro a 22 000 sulle 5 lezioni web costa 32 richieste:

```powershell
npm run bench:revision -- run --yes --runs 1 --limits 22000 --prompt bench/revision/prompts/conservativa.md --only <lezioni>
npm run bench:revision -- report --runs 1 --limits 22000 --prompt bench/revision/prompts/conservativa.md --only <lezioni>
```

Il report lo confronta con la revisione originale dell'app sulle stesse lezioni ed elenca i numeri e i grassetti persi solo da una delle due.

Dal 28/11/2026 il prompt dell'app è `conservativa.md`. Il prompt precedente, ereditato dal desktop, è in `prompts/originale.md`: per rifare una prova con quello, usa `--prompt bench/revision/prompts/originale.md`.

## Quota

Con i valori predefiniti, per 6 lezioni servono circa 89 richieste per ripetizione, cioè circa 178 con 2 ripetizioni: molti giorni di quota gratuita di una chiave. Senza `--yes`, `run` dice solo quante richieste farebbe.

Ogni risposta viene salvata appena arriva. Se la quota finisce su tutte le chiavi, `run` si ferma: rilanciandolo più tardi riparte da dove era rimasto. Le richieste vanno per ripetizione: prima la ripetizione 1 di tutti i limiti, poi la 2. Così il report diventa utile già a metà strada.

Per meno richieste: `--only` con 2–3 lezioni, oppure `--limits 22000,45000`.

## Cosa misura

Il confronto si fa sulla lezione intera rispetto alla fase 1, quindi un contenuto spostato da una sezione all'altra conta come tenuto:

- **numeri e codici** (37, 7,4, CD4, IL-6), **grassetti**, **parole lunghe** (almeno 10 lettere): voci distinte ancora presenti. Un doppione tolto non le abbassa, un dettaglio perso sì;
- **titoli** ancora presenti come titoli;
- **lunghezza** finale rispetto alla fase 1;
- **frasi ripetute** rimaste: è un minimo, perché le riformulazioni complete sfuggono;
- **giunzioni spezzate**: giunzioni tra blocchi audio vicine a un confine di sezione, i cui doppioni finiscono in due revisioni diverse.

Due righe fanno da riferimento: la fase 1 senza revisione e la revisione fatta allora dal desktop, salvata nella sessione.

Il report confronta solo coppie lezione × ripetizione complete per tutti i limiti. Elenca anche i numeri e i grassetti persi solo con i limiti più alti, da controllare a mano. La revisione cambia da un'esecuzione all'altra: conta la differenza solo se supera la variazione tra le ripetizioni.

`run --base http://127.0.0.1:<porta>` manda le richieste a un finto Gemini locale, per provare il banco senza quota.

# Banco della fase 1 (durata dei blocchi e modello)

Serve a capire quanto si possono allungare i blocchi audio (oggi 15 minuti) per fare meno richieste senza perdere dettaglio, e se un altro modello con blocchi più corti mandati in parallelo (Flash-Lite a 5 minuti, come fa Sbobby) tiene lo stesso dettaglio. Rifà la fase 1 su una lezione vera e confronta ogni trascrizione con quella dell'app (3.6 Flash, blocchi da 15 minuti).

La richiesta è quella dell'app: taglio con `chunkAudio` (60 s di sovrapposizione), `PROMPT_SISTEMA`, `buildChunkPrompt` con gli ultimi 2000 caratteri del blocco precedente, temperatura e modello dal profilo, una rigenerazione se l'uscita non è valida. Unica differenza: l'Opus 24 kbps mono lo fa ffmpeg invece di WebCodecs (stesse impostazioni). Serve quindi ffmpeg nel PATH, oppure `--ffmpeg <percorso>`.

Tutto resta in `webui/.bench/phase1/` (escluso da git): audio tagliato, risposte e report.

## Uso (da `webui/`)

```powershell
npm run bench:revision -- fase1-prepare --audio "C:\percorso\lezione.m4a" --title "Patologia generale L16"
npm run bench:revision -- fase1-plan                 # blocchi e richieste per durata: nessuna chiamata
$env:GEMINI_API_KEYS = "chiave1,chiave2"
npm run bench:revision -- fase1-run --yes            # trascrive i blocchi mancanti
npm run bench:revision -- fase1-report               # scrive .bench/phase1/report.md
```

Opzioni: `--minutes 15,20,30` e `--only slug` per tutti i comandi; per `fase1-plan` e `fase1-run` anche `--runs 2`, `--model <id>`, e per `fase1-run` `--gap <secondi>` (di default 60 diviso le richieste al minuto del modello, più 1: 13 s per Flash, 5 s per Flash-Lite) e `--base <url>` per un finto Gemini. Il report confronta tutte le trascrizioni salvate per le durate di `--minutes` (ogni modello e ripetizione) con il riferimento: `--ref 15` (15 se c'è tra le durate, se no la più corta) e `--ref-model` (di default il modello dell'app), sempre fatto come l'app, con la coda. `fase1-report` rifiuta `--model` e `--runs`: il riferimento si sceglie con `--ref-model`.

## Flash-Lite a 5 minuti e blocchi in parallelo

`--model gemini-3.5-flash-lite` usa un modello che l'app non offre, con le stesse impostazioni del modello di default (temperatura, prompt): cambia solo il modello. Quota gratuita: 15 richieste al minuto, 500 al giorno, separata da quella di 3.6 Flash. Un id che il banco non conosce viene rifiutato, invece di mandare in silenzio il modello di default, e così un `--model` (o `--ref-model`) scritto senza id.

`--no-tail` trascrive ogni blocco senza la coda del precedente, come se i blocchi partissero tutti insieme: ogni blocco riceve il prompt del primo. Queste risposte vanno in una cartella a parte (`<modello>--senza-coda`), quindi non toccano quelle con la coda. Solo senza coda i blocchi sono indipendenti: `--parallel N` ne manda fino a N in contemporanea, sempre con un invio ogni `--gap` secondi, e un blocco fallito non ferma gli altri. Una chiave non valida (Gemini risponde 400 "API key not valid") fa passare alla chiave seguente di `GEMINI_API_KEYS`, come la quota finita, e il blocco viene rimandato con quella; se non ce ne sono altre, il giro si ferma. Una chiave o un modello rifiutati (401, 403, 404) fermano invece subito tutto il giro: nessun altro blocco viene inviato. Gli altri 400 fanno fallire solo il loro blocco.

```powershell
npm run bench:revision -- fase1-prepare --audio "C:\percorso\lezione.m4a" --title "Patologia generale L16" --minutes 5
npm run bench:revision -- fase1-run --yes --minutes 5 --model gemini-3.5-flash-lite               # con la coda, in ordine
npm run bench:revision -- fase1-run --yes --minutes 5 --model gemini-3.5-flash-lite --no-tail --parallel 5
npm run bench:revision -- fase1-report --minutes 5,15                                              # riferimento: 15 min 3.6 Flash
```

Quando una trascrizione viene fatta tutta in un solo `fase1-run`, il banco salva quanto ci ha messo (`tempo.json`) e il report lo mostra nella colonna **Tempo**, con tra parentesi come è stata inviata: `×N` con `--parallel N`, `in ordine` un blocco alla volta, poi il `--gap` (per esempio "3.8 min (×5, 5 s)"). Comprende le attese tra un invio e l'altro: in ordine ogni blocco costa il più lungo tra la sua risposta e il `--gap`, e anche in parallelo parte un invio ogni `--gap` secondi per tutti i blocchi insieme. Quando la risposta di un blocco è più corta del `--gap` (Flash-Lite a 5 minuti), in ordine e in parallelo ci mettono quindi entrambi circa (blocchi − 1) × gap più una risposta e questa colonna non mostra cosa guadagna il parallelo (L16 a 5 minuti con Flash-Lite, 43 blocchi: 242 s in ordine, 227 s in parallelo; minimo 42 × 5 s = 210 s più una risposta). Quei due tempi sono stati misurati quando L16 era la seconda trascrizione del suo giro e il tempo partiva prima del primo invio, quindi comprendono anche fino a 5 s dell'attesa lasciata dalla trascrizione precedente; ora il tempo parte dal primo invio della trascrizione, ovunque cada nel giro. Quando la risposta è più lunga del `--gap` (3.6 Flash a 15 minuti: mediane da 38 a 105 s contro 13 s), in ordine ci vuole circa la somma delle risposte, in parallelo circa (blocchi − 1) × gap più una risposta con abbastanza blocchi in contemporanea, e la colonna mostra il guadagno. La colonna **Risposta per blocco (mediana)** dà il tempo di una richiesta senza le attese (un blocco rigenerato somma le sue due richieste, non l'attesa tra l'una e l'altra): con N blocchi in contemporanea e senza limite al minuto, una trascrizione durerebbe circa (blocchi / N) × quel tempo. I blocchi salvati prima di questa misura (senza `queuedMs` nel loro `.json`) contavano anche le attese del `--gap`, della coda e dei limiti al minuto: la colonna li salta, e mostra – finché non vengono rifatti.

`fase1-prepare` non fa richieste: taglia l'audio e codifica i blocchi una volta per ogni durata. Se il blocco più lungo supera 6 MB, l'app lo caricherebbe con la Files API invece di mandarlo direttamente, e il banco fa lo stesso.

## Quota

Una lezione di 3 ore (step = durata − 1 minuto):

| Blocchi | Richieste |
|---|---|
| 5 min | 45 |
| 15 min | 13 |
| 20 min | 10 |
| 30 min | 7 |

Un giro con 15, 20 e 30 su una lezione di 3 ore costa circa 30 richieste, più di una chiave gratuita al giorno (20). Su una lezione di 1 ora e mezza ne costa circa 16. Ogni risposta viene salvata subito: se la quota finisce, `fase1-run` riparte da dove era rimasto.

Per sapere quanto cambia una trascrizione da sola, rifai il riferimento: `fase1-run --yes --minutes 15 --runs 2` aggiunge solo la ripetizione 2 da 15 minuti (circa 13 richieste per 3 ore). Senza questa riga non si può dire se una differenza è dovuta alla durata o al caso.

Con Flash-Lite a 5 minuti una trascrizione costa circa 45 richieste, sulla quota di Flash-Lite (500 al giorno).

I blocchi di una trascrizione con la coda vanno in ordine, perché ognuno riceve la coda del precedente. Se un blocco fallisce, i successivi della stessa durata aspettano il prossimo `fase1-run`. Se cambia il prompt o il modello nel profilo, le risposte salvate non valgono più e vengono rifatte.

## Cosa misura

Il riferimento è la trascrizione dell'app: 3.6 Flash, blocchi da 15 minuti, con la coda. Ogni altra trascrizione viene misurata su quanti dettagli distinti del riferimento contiene ancora, in qualunque punto della lezione. I dettagli sono numeri e codici, grassetti e parole di almeno 10 lettere, gli stessi della fase 2.

- **Dettagli a inizio / metà / fine blocco**: gli stessi dettagli divisi per dove cadono nei blocchi della trascrizione misurata. Se un blocco è troppo lungo, il modello tende ad accorciare verso la fine: il calo si vede nell'ultimo terzo.
- **Per finestra**: dettagli tenuti in ogni finestra di 15 minuti della lezione.
- **Caratteri al minuto** di audio, blocchi **troncati** (MAX_TOKENS), **rigenerati**, **frasi ripetute** (doppioni nelle sovrapposizioni).
- **Solo qui**: dettagli presenti in questa trascrizione e non nel riferimento. Se sono molti, è il riferimento ad averli persi.
- Un elenco dei numeri e grassetti persi, con il minuto stimato, per controllarli sull'audio. Esclude quelli persi anche dalla ripetizione del riferimento.

Il **riepilogo** somma tutte le lezioni con il riferimento completo. Una trascrizione non completa in tutte queste lezioni ne resta fuori (il report dice quali) e compare solo nelle tabelle per lezione.

Il minuto di un dettaglio è stimato dalla sua posizione nel testo del blocco di riferimento. È approssimativo, ma basta a distinguere l'inizio dalla fine di un blocco.
