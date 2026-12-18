'use strict';

const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PREFIX = 'nikke-2x2-e2e-';
const MARKER = '.nikke-e2e-profile';
const PROFILE_VAR = 'NIKKE_E2E_PROFILE';
const TOKEN_VAR = 'NIKKE_E2E_PROFILE_TOKEN';

function requireDisposableProfile(directory, token) {
  const temp = fs.realpathSync(os.tmpdir());
  if (typeof directory !== 'string' || !path.isAbsolute(directory) ||
      path.dirname(directory) !== temp ||
      !path.basename(directory).startsWith(PREFIX) ||
      !/^[A-Za-z0-9]{6,}$/.test(path.basename(directory).slice(PREFIX.length)) ||
      typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token) ||
      !fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() ||
      fs.realpathSync(directory) !== directory) {
    throw new Error('Missing or unsafe disposable Electron profile');
  }
  const marker = path.join(directory, MARKER);
  const stat = fs.lstatSync(marker, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size !== token.length || fs.readFileSync(marker, 'utf8') !== token) {
    throw new Error('Missing or invalid disposable Electron profile marker');
  }
  return directory;
}

function assertReportedProfile(paths, directory) {
  if (paths?.userData !== directory || paths?.sessionData !== directory) {
    throw new Error('Electron did not bind both storage paths to the disposable profile');
  }
}

// Called by a test-only main before requiring the game's main process or IPC handlers.
function bindTestProfile(app, env = process.env) {
  const directory = requireDisposableProfile(env[PROFILE_VAR], env[TOKEN_VAR]);
  if (app.isReady() || app.commandLine.getSwitchValue('user-data-dir') !== directory ||
      fs.lstatSync(path.join(directory, 'saves'), { throwIfNoEntry: false })) {
    throw new Error('Refusing to start the game without a fresh, early-bound test profile');
  }
  app.setPath('userData', directory);
  app.setPath('sessionData', directory);
  assertReportedProfile({
    userData: app.getPath('userData'),
    sessionData: app.getPath('sessionData'),
  }, directory);
}

async function withElectronTestProfile(electron, { projectRoot, executablePath }, run) {
  const temp = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(temp, PREFIX));
  const token = randomBytes(16).toString('hex');
  fs.writeFileSync(path.join(directory, MARKER), token, { flag: 'wx', mode: 0o600 });

  let application;
  try {
    requireDisposableProfile(directory, token);
    application = await electron.launch({
      executablePath,
      args: [
        '--user-data-dir=' + directory,
        path.join(projectRoot, 'tools', 'electron_test_app.cjs'),
      ],
      env: { ...process.env, [PROFILE_VAR]: directory, [TOKEN_VAR]: token },
    });
    const paths = await application.evaluate(({ app }) => ({
      userData: app.getPath('userData'),
      sessionData: app.getPath('sessionData'),
    }));
    assertReportedProfile(paths, directory);
    return await run(application);
  } finally {
    // Close first. On a failed close, leave only the disposable directory for inspection.
    if (application) await application.close();
    requireDisposableProfile(directory, token);
    fs.rmSync(directory, { recursive: true, maxRetries: 3 });
  }
}

module.exports = { bindTestProfile, withElectronTestProfile };
