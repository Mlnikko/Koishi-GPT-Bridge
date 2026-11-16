'use strict';
const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');

const runFile = promisify(execFile);
const MAC_DIALOG = `function run(argv) {
  ObjC.import('Cocoa');
  var app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  var panel = $.NSSavePanel.savePanel;
  panel.title = $('保存浏览器扩展 ZIP');
  panel.nameFieldStringValue = $(argv[0]);
  panel.allowedFileTypes = $(['zip']);
  panel.allowsOtherFileTypes = false;
  panel.canCreateDirectories = true;
  panel.extensionHidden = false;
  panel.directoryURL = $.NSURL.fileURLWithPath($.NSHomeDirectory().stringByAppendingPathComponent('Downloads'));
  app.activateIgnoringOtherApps(true);
  return panel.runModal === $.NSModalResponseOK ? ObjC.unwrap(panel.URL.path) : '';
}`;
const WINDOWS_DIALOG = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding
$dialog = New-Object System.Windows.Forms.SaveFileDialog
$owner = New-Object System.Windows.Forms.Form
try {
  $owner.TopMost = $true
  $dialog.Title = '保存浏览器扩展 ZIP'
  $dialog.Filter = 'ZIP (*.zip)|*.zip'
  $dialog.DefaultExt = 'zip'
  $dialog.AddExtension = $true
  $dialog.OverwritePrompt = $true
  $dialog.CheckPathExists = $true
  $dialog.FileName = [Environment]::GetEnvironmentVariable('KOISHI_BRIDGE_ZIP_NAME')
  $dialog.InitialDirectory = [Environment]::GetFolderPath('MyDocuments')
  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::Write($dialog.FileName)
  }
} finally {
  $dialog.Dispose()
  $owner.Dispose()
}`;

// Static programs receive the suggested name as data, never as shell code.
// Both dialogs confirm replacement of an existing ZIP before returning a path.
async function chooseSaveFile({ filename, signal }, { platform = process.platform, run = runFile } = {}) {
  let file, args, env;
  if (platform === 'darwin') {
    file = '/usr/bin/osascript';
    args = ['-l', 'JavaScript', '-e', MAC_DIALOG, filename];
  } else if (platform === 'win32') {
    file = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(WINDOWS_DIALOG, 'utf16le').toString('base64')];
    env = { ...process.env, KOISHI_BRIDGE_ZIP_NAME: filename };
  } else {
    throw Error('当前系统暂不支持保存位置选择，请在 Chrome / Edge 中打开同一控制台下载 ZIP。');
  }
  try {
    const { stdout } = await run(file, args, { encoding: 'utf8', windowsHide: true, signal, ...(env && { env }) });
    // osascript appends one newline; preserve spaces in user-chosen names.
    const selected = platform === 'darwin' ? stdout.replace(/\r?\n$/, '') : stdout;
    return selected || null;
  } catch (cause) {
    if (signal?.aborted) throw cause;
    throw Error('无法打开系统保存窗口，请在 Chrome / Edge 中打开同一控制台下载 ZIP。', { cause });
  }
}

module.exports = { chooseSaveFile };
