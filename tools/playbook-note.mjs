#!/usr/bin/env node
// Print the optional project writing tips.
import fs from 'node:fs';
import { playbookMarkdown } from '../shared/playbook.mjs';

const target = process.argv[2] || '-';
const note = playbookMarkdown() + '\n';

if (target === '-') process.stdout.write(note);
else { fs.writeFileSync(target, note); console.log(`Wrote ${target} (${note.length.toLocaleString('en-US')} characters)`); }
