'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);

async function codexProcesses() {
  if (process.platform === 'win32') {
    // Use .NET directly: inherited PSModulePath can point Windows PowerShell at
    // incompatible PowerShell 7 modules in an extension host.
    const script = '$ErrorActionPreference="Stop"; [void][System.Reflection.Assembly]::LoadWithPartialName("System.Management"); $searcher=[System.Management.ManagementObjectSearcher]::new("SELECT ProcessId FROM Win32_Process WHERE Name=\'codex.exe\' OR Name=\'codex\'"); foreach($p in $searcher.Get()){[Console]::WriteLine($p.ProcessId)}; $searcher.Dispose()';
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 });
    if (!stdout.trim()) return [];
    return stdout.trim().split(/\s+/).map(Number).filter(Number.isSafeInteger);
  }
  const { stdout } = await run('ps', ['-A', '-o', 'pid=,comm='], { timeout: 15000 });
  return stdout.split('\n').map(line => line.trim().match(/^(\d+)\s+(.+)$/))
    .filter(m => m && /(?:^|\/)codex(?:\.exe)?$/.test(m[2])).map(m => Number(m[1]));
}

async function parentPid(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('Could not identify the launcher parent process.');
  let stdout;
  if (process.platform === 'win32') {
    const script = `$ErrorActionPreference="Stop"; [void][System.Reflection.Assembly]::LoadWithPartialName("System.Management"); $searcher=[System.Management.ManagementObjectSearcher]::new("SELECT ParentProcessId FROM Win32_Process WHERE ProcessId=${pid}"); foreach($p in $searcher.Get()){[Console]::WriteLine($p.ParentProcessId)}; $searcher.Dispose()`;
    ({ stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000 }));
  } else ({ stdout } = await run('ps', ['-p', String(pid), '-o', 'ppid='], { timeout: 15000 }));
  const result = Number(stdout.trim());
  if (!Number.isSafeInteger(result) || result < 1) throw new Error('Could not identify the launcher parent process.');
  return result;
}

module.exports = { codexProcesses, parentPid };
