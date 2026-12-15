// Starts the desktop app. Used by `npm start`, start.bat and start.sh.
//
// Makes sure the Electron binary is actually there before launching: some npm
// setups install the electron package but skip its download step, which
// leaves the package without the app it is supposed to run.
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const major = Number(process.versions.node.split('.')[0]);
if (major < 18) {
  console.error(`Node.js ${process.versions.node} is too old. Install the LTS version from https://nodejs.org and try again.`);
  process.exit(1);
}

function electronBinary() {
  try {
    const resolved = require.resolve('electron', { paths: [ROOT] });
    delete require.cache[resolved];
    return require(resolved); // the package exports the path to the binary
  } catch {
    return null;
  }
}

let binary = electronBinary();
if (!binary) {
  let installer;
  try {
    installer = require.resolve('electron/install.js', { paths: [ROOT] });
  } catch {
    console.error('Electron is not installed. Run "npm install" first (start.bat / start.sh do it for you).');
    process.exit(1);
  }
  console.log('Downloading Electron (first run only, about 100 MB)...');
  const r = spawnSync(process.execPath, [installer], { cwd: path.dirname(installer), stdio: 'inherit' });
  binary = r.status === 0 ? electronBinary() : null;
  if (!binary) {
    console.error('Could not download Electron. Check your internet connection and run the start script again.');
    process.exit(1);
  }
}

const child = spawn(binary, [ROOT], { stdio: 'inherit', windowsHide: false });
child.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
