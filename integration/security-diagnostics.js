'use strict';
const vscode = require('vscode');
const assert = require('node:assert/strict');

// Run only in a disposable --user-data-dir / --extensions-dir. The optional
// expected-alert count is metadata; this test never opens transcript bodies.
async function run() {
  const before = vscode.workspace.getConfiguration('chatgpt').get('cliExecutable');
  const extension = vscode.extensions.getExtension('xTnK.codex-switchboard');
  assert.ok(extension);
  const api = await extension.activate();
  assert.equal(api.version, extension.packageJSON.version);
  await vscode.commands.executeCommand('codexSwitchboard.diagnostics');
  const text = vscode.window.activeTextEditor.document.getText();
  assert.ok(text.includes('Windows Security event history:'));
  assert.ok(text.includes('no transcript contents are read or uploaded'));
  const count = Number(text.match(/Recently flagged transcript paths: (\d+)/)?.[1]);
  assert.ok(Number.isFinite(count));
  if (process.env.CODEX_SWITCHBOARD_EXPECT_ALERTS) assert.ok(count >= Number(process.env.CODEX_SWITCHBOARD_EXPECT_ALERTS));
  assert.equal(vscode.workspace.getConfiguration('chatgpt').get('cliExecutable'), before);
  console.log('PASS: real VS Code security diagnostics, metadata-only alert reporting, and no account/executable changes.');
}
module.exports = { run };
