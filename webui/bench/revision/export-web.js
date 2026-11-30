// Da incollare nella console (F12 → Console) di https://elsbobinator.com, nel browser in cui hai
// fatto le sbobine. Legge soltanto: scarica "sbobine-fase1.json" con il testo di fase 1 e la
// revisione di ogni sbobina finita ancora nel browser. Poi:
//   npm --prefix webui run bench:revision -- prepare --from <percorso>\sbobine-fase1.json
(async () => {
  const request = r => new Promise((ok, ko) => { r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error); });
  const db = await request(indexedDB.open('el-sbobinator-web'));
  const all = await request(db.transaction('checkpoints').objectStore('checkpoints').getAll());
  db.close();
  const lectures = all
    .filter(s => s.stage === 'done' && Array.isArray(s.chunkTexts) && s.chunkTexts.length)
    .map(s => ({
      id: s.id,
      title: s.title || (s.file && s.file.name) || s.id,
      model: s.settings && s.settings.model,
      macroCharLimit: s.settings && s.settings.macroCharLimit,
      stage: s.stage,
      chunkTexts: s.chunkTexts,
      revised: s.revised || null,
      failedBlocks: s.failedBlocks || [],
    }));
  const blob = new Blob([JSON.stringify({ format: 'el-sbobinator-phase1', exportedAt: new Date().toISOString(), lectures })], { type: 'application/json' });
  const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'sbobine-fase1.json' });
  link.click();
  console.table(lectures.map(l => ({ sbobina: l.title, modello: l.model, blocchi: l.chunkTexts.length })));
})();
