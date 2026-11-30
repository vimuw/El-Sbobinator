// Starts the revision bench through Vite's module runner, so bench.ts imports the app's own
// pipeline modules (TypeScript, JSON profile) unchanged. Usage: npm run bench:revision -- <command>.
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { module } = await runnerImport(fileURLToPath(new URL('./bench.ts', import.meta.url)));
try {
  await module.main(process.argv.slice(2), root);
} catch (error) {
  console.error(`Errore: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}
