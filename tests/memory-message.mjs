// Out-of-memory errors of the background calculation must read as an understandable message, not as the raw error
import { errText, workerError } from '../src/ui/context.js';
let bad = 0;
const check = (name, ok) => { if (!ok) bad++; console.log(`${ok ? '  ok' : '!! FEHLER'} ${name}`); };
const raw = 'Cannot read properties of undefined (reading \'numTri\')';
const fromWorker = errText(workerError({ type: 'error', msg: raw, wasm: true, memory: true }));
check('worker error flagged as memory shows the memory message', /Arbeitsspeicher|memory is probably/.test(fromWorker) && fromWorker.includes(raw));
check('a RangeError of the main thread shows the memory message', /Arbeitsspeicher|memory is probably/.test(errText(new RangeError('Array buffer allocation failed'))));
check('an ordinary error stays as it is', errText(new Error('Datei fehlt')) === 'Datei fehlt');
check('a WebAssembly error keeps its own message', /Interner Rechenfehler|Internal calculation/.test(errText(workerError({ type: 'error', msg: 'unreachable', wasm: true }))));
process.exit(bad ? 1 : 0);
