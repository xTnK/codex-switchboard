'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const tests = fs.readdirSync('test').filter(name => name.endsWith('.test.js')).map(name => path.join('test', name));
const result = spawnSync(process.execPath, ['--test', ...tests], { stdio: 'inherit', windowsHide: true });
process.exitCode = result.status ?? 1;
