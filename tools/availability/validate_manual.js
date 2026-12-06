#!/usr/bin/env node
// CLI validator for the curated availability file. Dev/CI only: it is not part of
// the packaged app. Prints every problem at once so editing `manual.json` is a
// quick loop.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AvailabilityValidationError,
  normalizeAvailabilityDocument,
} from '../../shared/availability/validate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');
const target = process.argv[2]
  ? path.resolve(process.cwd(), process.argv[2])
  : path.join(root, 'shared/availability/manual.json');
const relative = path.relative(root, target) || target;

let raw;
try {
  raw = JSON.parse(fs.readFileSync(target, 'utf8'));
} catch (err) {
  console.error(`FAIL: no se pudo leer ${relative}: ${err.message}`);
  process.exitCode = 1;
}

if (raw !== undefined) {
  try {
    const doc = normalizeAvailabilityDocument(raw);
    console.log(`OK: ${doc.items.length} ítem(s) de disponibilidad en ${relative}`);
  } catch (err) {
    if (err instanceof AvailabilityValidationError) {
      console.error(`FAIL: ${relative} tiene errores:`);
      for (const problem of err.errors) console.error(`- ${problem}`);
    } else {
      console.error(`FAIL: ${err.message}`);
    }
    process.exitCode = 1;
  }
}
