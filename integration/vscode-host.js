'use strict';
const vscode = require('vscode');
const assert = require('node:assert/strict');

async function run() {
  const before = vscode.workspace.getConfiguration('chatgpt').get('cliExecutable');
  const extension = vscode.extensions.getExtension('xTnK.codex-switchboard');
  assert.ok(extension, 'Switchboard extension must be installed or under development.');
  const api = await extension.activate(); assert.equal(api.version, extension.packageJSON.version);
  const commands = await vscode.commands.getCommands(true);
  for (const name of ['addAccount', 'reconnectAccount', 'switchAccount', 'importHistory', 'enable', 'disable', 'diagnostics']) assert.ok(commands.includes(`codexSwitchboard.${name}`));
  await vscode.commands.executeCommand('codexSwitchboard.diagnostics');
  assert.equal(vscode.workspace.getConfiguration('chatgpt').get('cliExecutable'), before, 'Installation and activation must not replace the Codex executable.');
  console.log('PASS: isolated VS Code host activation, command registration, diagnostics and no implicit integration changes.');
}
module.exports = { run };
