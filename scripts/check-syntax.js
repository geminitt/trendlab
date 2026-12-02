'use strict';

// Recursively syntax-check every JavaScript file without loading it.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const excluded = new Set(['node_modules', '.git', '.pixi', 'logs', 'data', 'backups',
  '__pycache__']);
const files = [];

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!excluded.has(entry.name)) walk(path.join(directory, entry.name));
    } else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.cjs'))) {
      files.push(path.join(directory, entry.name));
    }
  }
}

walk(root);
files.sort();

function check(file) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status === 0) return null;
  const output = (result.stderr || result.stdout || String(result.error || '')).trim();
  // A .js file can use ESM syntax even when the nearest package.json is CommonJS.
  // Parse it again as a module so a valid file is not reported as a syntax failure.
  if (file.endsWith('.js') && /import statement outside a module|Unexpected token 'export'/.test(output)) {
    const asModule = spawnSync(process.execPath, ['--input-type=module', '--check'], {
      encoding: 'utf8',
      input: fs.readFileSync(file)
    });
    if (asModule.status === 0) return null;
    return (asModule.stderr || asModule.stdout || String(asModule.error || '')).trim();
  }
  return output;
}

const failures = [];
for (const file of files) {
  const output = check(file);
  if (output !== null) failures.push({ file: path.relative(root, file), output });
}

if (failures.length) {
  for (const failure of failures) {
    console.error(failure.file);
    console.error(failure.output);
  }
  console.error(`Syntax check failed: ${failures.length} of ${files.length} file(s).`);
  process.exitCode = 1;
} else {
  console.log(`Syntax check passed: ${files.length} file(s).`);
}
