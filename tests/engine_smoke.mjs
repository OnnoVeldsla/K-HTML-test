// Node-smoketest: laadt de inline engine-scripts uit site/index.html en controleert de control-instantie.
import fs from 'node:fs'; import vm from 'node:vm';
const html = fs.readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const ctx = vm.createContext({ WebAssembly, TextDecoder, TextEncoder, Uint8Array, atob, console });
for (const s of scripts) vm.runInContext(s, ctx);
const r = vm.runInContext(`(() => { const b = Uint8Array.from(atob(KURG_WASM_B64), c => c.charCodeAt(0));
  const c = kurgControl(kurgInstantiate(new WebAssembly.Module(b))); const names = []; for (let i = 0; i < 128; i++) names.push(c.name(i));
  const bank = c.exportSyx(1); const back = bank ? c.importSyx(bank) : -1;
  return { count: c.count, names, bank: bank && bank.length, back, patched: kurgStartEngine.toString().includes('givenCtx') }; })()`, ctx);
const fail = (m) => { console.error('NOK', m); process.exit(1); };
if (!(r.count > 0)) fail('geen parameters'); if (r.names.filter(Boolean).length !== 128) fail('niet 128 programmanamen');
if (!r.bank) fail('bank-export leeg'); if (!(r.back > 0)) fail('bank-import (localStorage-route) faalt'); if (!r.patched) fail('patch P1 ontbreekt');
console.log(`OK engine: ${r.count} parameters, 128 programma's (A1 "${r.names[0].trim()}"), bank ${r.bank} bytes, rondreis import ${r.back}`);
