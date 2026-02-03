#!/usr/bin/env node
import { main } from '../src/main.js';

main(process.argv.slice(2)).catch((err) => {
  const msg = err?.stack || String(err);
  process.stderr.write(msg + '\n');
  process.exitCode = 1;
});
