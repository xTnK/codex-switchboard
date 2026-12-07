'use strict';
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const runFile = promisify(execFile);
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/ig;

// Read-only Windows event metadata. No transcript reads, scan exclusions,
// remediation, uploads, credentials or dynamically constructed PowerShell code.
const DEFENDER_QUERY = String.raw`
$ErrorActionPreference = 'Stop'
try {
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  [void][System.Reflection.Assembly]::LoadWithPartialName('System.Web.Extensions')
  $json = [System.Web.Script.Serialization.JavaScriptSerializer]::new()
  $homes = $json.DeserializeObject($env:CODEX_SWITCHBOARD_HISTORY_HOMES)
  $roots = @($homes | ForEach-Object { [System.IO.Path]::GetFullPath($_).TrimEnd('\') + '\' })
  $query = [System.Diagnostics.Eventing.Reader.EventLogQuery]::new('Microsoft-Windows-Windows Defender/Operational', [System.Diagnostics.Eventing.Reader.PathType]::LogName, '*[System[(EventID=1116 or EventID=1117) and TimeCreated[timediff(@SystemTime) <= 604800000]]]')
  $query.ReverseDirection = $true
  $reader = [System.Diagnostics.Eventing.Reader.EventLogReader]::new($query)
  $rows = [System.Collections.Generic.List[object]]::new()
  $count = 0
  $truncated = $false
  try {
    while ($null -ne ($event = $reader.ReadEvent())) {
      try {
        if (++$count -gt 2000) { $truncated = $true; break }
        $xml = [xml]$event.ToXml()
        $raw = ''
        foreach ($value in $xml.Event.EventData.Data) { if ($value.Name -eq 'Path') { $raw = $value.'#text' } }
        foreach ($entry in ($raw -split ';(?=file:_)|[\r\n]')) {
          if (-not $entry.StartsWith('file:_', [System.StringComparison]::OrdinalIgnoreCase)) { continue }
          $file = $entry.Substring(6).Trim()
          if (-not [System.IO.Path]::IsPathRooted($file)) { continue }
          $file = [System.IO.Path]::GetFullPath($file)
          if (-not $file.EndsWith('.jsonl', [System.StringComparison]::OrdinalIgnoreCase)) { continue }
          foreach ($root in $roots) {
            if ($file.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)) {
              $rows.Add(@{ path = $file; eventId = [int]$event.Id })
              break
            }
          }
        }
      } finally { $event.Dispose() }
    }
  } finally { $reader.Dispose() }
  [Console]::WriteLine($json.Serialize(@{ events = $rows.ToArray(); truncated = $truncated }))
} catch {
  [Console]::Error.WriteLine('Windows Security event history could not be read.')
  exit 1
}`;

function protectionFromEvents(events, homes, platform = process.platform) {
  const paths = platform === 'win32' ? path.win32 : path;
  const normalize = value => platform === 'win32' ? paths.resolve(value).toLowerCase() : paths.resolve(value);
  const roots = homes.map(normalize), blockedPaths = new Set(), blockedIds = new Set();
  for (const event of events) {
    if (![1116, 1117].includes(event.eventId) || typeof event.path !== 'string' || !paths.isAbsolute(event.path) || !event.path.toLowerCase().endsWith('.jsonl')) continue;
    const file = normalize(event.path);
    if (!roots.some(root => {
      const relative = paths.relative(root, file);
      return relative !== '' && relative !== '..' && !relative.startsWith('..' + paths.sep) && !paths.isAbsolute(relative);
    })) continue;
    blockedPaths.add(file);
    for (const id of paths.basename(file).match(UUID_PATTERN) || []) blockedIds.add(id.toLowerCase());
  }
  return { status: 'available', platform, blockedPaths, blockedIds };
}

function blocked(file, protection, threadId) {
  if (!protection) return false;
  const paths = protection.platform === 'win32' ? path.win32 : path;
  const normalized = protection.platform === 'win32' ? paths.resolve(file).toLowerCase() : paths.resolve(file);
  if (protection.blockedPaths.has(normalized)) return true;
  if (threadId && protection.blockedIds.has(threadId.toLowerCase())) return true;
  return (paths.basename(file).match(UUID_PATTERN) || []).some(id => protection.blockedIds.has(id.toLowerCase()));
}

async function historyProtection(homes, { platform = process.platform, execute = runFile } = {}) {
  const empty = protectionFromEvents([], homes, platform);
  if (platform !== 'win32') return { ...empty, status: 'not-applicable' };
  try {
    const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', DEFENDER_QUERY], {
      env: { ...process.env, CODEX_SWITCHBOARD_HISTORY_HOMES: JSON.stringify(homes) },
      windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024,
    });
    const result = JSON.parse(stdout);
    if (!Array.isArray(result.events) || result.events.length > 2000 || result.truncated !== false) throw new Error('Incomplete event metadata.');
    return protectionFromEvents(result.events, homes, platform);
  } catch { return { ...empty, status: 'unavailable' }; }
}

module.exports = { historyProtection, protectionFromEvents, blocked };
