import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import helpers from './electron_test_profile.cjs';

const { bindTestProfile, withElectronTestProfile } = helpers;
const projectRoot = path.resolve('fake-project');
const executablePath = path.join(projectRoot, 'fake-electron.exe');

function fakeApp(switchValue, { ready = false, ignoredPath } = {}) {
  const paths = new Map();
  return {
    commandLine: {
      getSwitchValue(key) {
        assert.equal(key, 'user-data-dir');
        return switchValue;
      },
    },
    isReady: () => ready,
    setPath: (key, value) => { if (key !== ignoredPath) paths.set(key, value); },
    getPath: (key) => paths.get(key),
    paths,
  };
}

function fakePlayer(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'nikke-fake-player-'));
  fs.mkdirSync(path.join(root, 'saves'));
  const save = path.join(root, 'saves', 'progress.json');
  fs.writeFileSync(save, 'synthetic player progress');
  t.after(() => fs.rmSync(root, { recursive: true }));
  return {
    root,
    assertUnchanged: () => assert.equal(fs.readFileSync(save, 'utf8'), 'synthetic player progress'),
  };
}

function fakeElectron(log, { overridePaths, closeError, launchError, onLaunch } = {}) {
  return {
    async launch(options) {
      const { args, env } = options;
      const directory = env.NIKKE_E2E_PROFILE;
      log.directory = directory;
      assert.equal(options.executablePath, executablePath);
      assert.deepEqual(args, [
        '--user-data-dir=' + directory,
        path.join(projectRoot, 'tools', 'electron_test_app.cjs'),
      ]);
      const app = fakeApp(directory);
      bindTestProfile(app, env);
      log.env = env;
      onLaunch?.(directory);
      if (launchError) throw launchError;
      return {
        async evaluate(check) {
          const paths = check({ app });
          return overridePaths ? overridePaths(paths) : paths;
        },
        async close() {
          assert.ok(fs.existsSync(directory), 'close must precede cleanup');
          log.closed = true;
          if (closeError) throw closeError;
        },
      };
    },
  };
}

function runWith(electron, run) {
  return withElectronTestProfile(electron, { projectRoot, executablePath }, run);
}

test('each launch receives a unique empty save path and cleans it after close', async (t) => {
  const player = fakePlayer(t);
  const logs = [{}, {}];
  await Promise.all(logs.map((log) => runWith(fakeElectron(log), async () => {
    assert.equal(log.closed, undefined);
    assert.notEqual(log.directory, player.root);
    assert.ok(!fs.existsSync(path.join(log.directory, 'saves')));
    fs.mkdirSync(path.join(log.directory, 'saves'));
    fs.writeFileSync(path.join(log.directory, 'saves', 'progress.json'), 'disposable progress');
  })));
  assert.notEqual(logs[0].directory, logs[1].directory);
  for (const log of logs) {
    assert.equal(log.closed, true);
    assert.ok(!fs.existsSync(log.directory));
  }
  player.assertUnchanged();
});

test('missing or out-of-scope profile cannot bind anything', (t) => {
  const player = fakePlayer(t);
  const app = fakeApp(player.root);
  assert.throws(() => bindTestProfile(app, {}), /Missing or unsafe/);
  assert.throws(() => bindTestProfile(app, {
    NIKKE_E2E_PROFILE: player.root,
    NIKKE_E2E_PROFILE_TOKEN: 'a'.repeat(32),
  }), /Missing or unsafe/);
  assert.equal(app.paths.size, 0);
  player.assertUnchanged();
});

test('bootstrap rejects wrong token, wrong launch switch, late binding and existing save path', async (t) => {
  const player = fakePlayer(t);
  const log = {};
  await runWith(fakeElectron(log), async () => {
    const app = fakeApp(log.directory);
    assert.throws(() => bindTestProfile(app, { ...log.env, NIKKE_E2E_PROFILE_TOKEN: 'z'.repeat(32) }), /Missing or unsafe/);
    assert.throws(() => bindTestProfile(app, {
      ...log.env, NIKKE_E2E_PROFILE_TOKEN: '0'.repeat(32) === log.env.NIKKE_E2E_PROFILE_TOKEN ? '1'.repeat(32) : '0'.repeat(32),
    }), /invalid disposable/);
    assert.equal(app.paths.size, 0);
    assert.throws(() => bindTestProfile(fakeApp(player.root), log.env), /fresh, early-bound/);
    assert.throws(() => bindTestProfile(fakeApp(log.directory, { ready: true }), log.env), /fresh, early-bound/);
    assert.throws(() => bindTestProfile(fakeApp(log.directory, {
      ignoredPath: 'sessionData',
    }), log.env), /did not bind both/);
    const saves = path.join(log.directory, 'saves');
    fs.symlinkSync(path.join(player.root, 'saves'), saves, 'junction');
    assert.throws(() => bindTestProfile(app, log.env), /fresh, early-bound/);
    fs.rmSync(saves, { recursive: true });
    assert.equal(app.paths.size, 0);
  });
  player.assertUnchanged();
});

test('missing, foreign or wrong session path prevents test callback', async (t) => {
  const player = fakePlayer(t);
  for (const overridePaths of [
    () => null,
    () => ({ userData: player.root, sessionData: player.root }),
    (paths) => ({ ...paths, sessionData: player.root }),
  ]) {
    const log = {};
    let didRun = false;
    await assert.rejects(runWith(fakeElectron(log, { overridePaths }), async () => {
      didRun = true;
    }), /did not bind both/);
    assert.equal(didRun, false);
    assert.equal(log.closed, true);
    assert.ok(!fs.existsSync(log.directory));
  }
  player.assertUnchanged();
});

test('launch or callback failure also tears down the created profile', async () => {
  const launch = {};
  await assert.rejects(runWith(fakeElectron(launch, { launchError: new Error('mock launch failure') }), () => {
    assert.fail('failing launch should not run the tests');
  }), /mock launch failure/);
  assert.ok(!fs.existsSync(launch.directory));

  const scenario = {};
  await assert.rejects(runWith(fakeElectron(scenario), async () => {
    throw new Error('mock test failure');
  }), /mock test failure/);
  assert.equal(scenario.closed, true);
  assert.ok(!fs.existsSync(scenario.directory));
});

test('if the app cannot close, only its disposable profile is retained', async (t) => {
  const player = fakePlayer(t);
  const log = {};
  t.after(() => { if (log.directory) fs.rmSync(log.directory, { recursive: true, force: true }); });
  await assert.rejects(runWith(fakeElectron(log, {
    closeError: new Error('mock close failure'),
  }), async () => {}), /mock close failure/);
  assert.ok(fs.existsSync(log.directory));
  player.assertUnchanged();
});
