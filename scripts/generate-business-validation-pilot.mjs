#!/usr/bin/env node

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  buildPilotPack,
  parseJsonl,
} from './business-validation-pilot-lib.mjs';

const sourceCases = parseJsonl(
  await readFile('eval/business_validation_cases.jsonl', 'utf8'),
  'business validation source',
);
const pack = buildPilotPack(sourceCases);

for (const [path, content] of Object.entries(pack.outputs)) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf8');
  console.log(`generated ${path}`);
}

console.log(
  `controlled pilot ready: cases=${pack.pilotCases.length}, ` +
    `assignments=${pack.assignments.length}, status=not_started`,
);
