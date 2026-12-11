import {jest, describe, it, expect, beforeEach, afterEach} from '@jest/globals';
import path from 'path';

jest.unstable_mockModule('@actions/cache', () => ({
  saveCache: jest.fn(),
  restoreCache: jest.fn(),
  isFeatureAvailable: jest.fn()
}));

jest.unstable_mockModule('@actions/glob', () => ({
  create: jest.fn(),
  hashFiles: jest.fn()
}));

jest.unstable_mockModule('@actions/core', () => ({
  info: jest.fn(),
  warning: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
  notice: jest.fn(),
  setFailed: jest.fn(),
  setOutput: jest.fn(),
  getInput: jest.fn(),
  getBooleanInput: jest.fn(),
  getMultilineInput: jest.fn(),
  addPath: jest.fn(),
  exportVariable: jest.fn(),
  saveState: jest.fn(),
  getState: jest.fn(),
  setSecret: jest.fn(),
  isDebug: jest.fn(() => false),
  startGroup: jest.fn(),
  endGroup: jest.fn(),
  group: jest.fn((_name: string, fn: () => Promise<unknown>) => fn()),
  toPlatformPath: jest.fn((p: string) => p),
  toWin32Path: jest.fn((p: string) => p),
  toPosixPath: jest.fn((p: string) => p)
}));

// Import real cache-utils (with mocked @actions) before mocking it
const realCacheUtils = await import('../src/cache-utils.js');

jest.unstable_mockModule('../src/cache-utils.js', () => ({
  ...realCacheUtils,
  getCacheDirectoryPath: jest.fn()
}));

const cache = await import('@actions/cache');
const core = await import('@actions/core');
const glob = await import('@actions/glob');
const cacheRestore = await import('../src/cache-restore.js');
const cacheUtils = await import('../src/cache-utils.js');

describe('restoreCache', () => {
  let hashFilesSpy: jest.Mock<typeof glob.hashFiles>;
  let getCacheDirectoryPathSpy: jest.Mock<
    typeof cacheUtils.getCacheDirectoryPath
  >;
  let restoreCacheSpy: jest.Mock<typeof cache.restoreCache>;
  let setOutputSpy: jest.Mock<typeof core.setOutput>;

  const versionSpec = '1.13.1';
  const packageManager = 'default';
  const cacheDependencyPath = 'path';
  const expectedPrimaryKey = () => {
    const linuxVersion =
      process.env.RUNNER_OS === 'Linux' ? `${process.env.ImageOS}-` : '';
    return `setup-go-${process.env.RUNNER_OS}-${process.arch}-${linuxVersion}go-${versionSpec}-file_hash`;
  };
  const cacheDirectory = path.resolve('cache_directory_path');
  const cachePaths = [cacheDirectory, cacheDirectory];
  const record = (
    requestedKey: string,
    matchedKey: string,
    paths: string[] = cachePaths
  ) => ({
    requestedKey,
    matchedKey,
    cachePaths: paths
  });

  let originalWorkspace: string | undefined;
  let originalRestoredCaches: string | undefined;

  beforeEach(() => {
    originalWorkspace = process.env.GITHUB_WORKSPACE;
    originalRestoredCaches = process.env.SETUP_GO_RESTORED_CACHES;
    process.env.GITHUB_WORKSPACE = '/test/workspace';
    delete process.env.SETUP_GO_RESTORED_CACHES;
    //Arrange
    hashFilesSpy = glob.hashFiles as jest.Mock<typeof glob.hashFiles>;
    getCacheDirectoryPathSpy = cacheUtils.getCacheDirectoryPath as jest.Mock<
      typeof cacheUtils.getCacheDirectoryPath
    >;
    restoreCacheSpy = cache.restoreCache as jest.Mock<
      typeof cache.restoreCache
    >;
    (
      core.exportVariable as jest.Mock<typeof core.exportVariable>
    ).mockImplementation((name, value) => {
      process.env[name] = String(value);
    });
    setOutputSpy = core.setOutput as jest.Mock<typeof core.setOutput>;

    getCacheDirectoryPathSpy.mockResolvedValue(cachePaths);
  });

  afterEach(() => {
    if (originalWorkspace === undefined) {
      delete process.env.GITHUB_WORKSPACE;
    } else {
      process.env.GITHUB_WORKSPACE = originalWorkspace;
    }
    if (originalRestoredCaches === undefined) {
      delete process.env.SETUP_GO_RESTORED_CACHES;
    } else {
      process.env.SETUP_GO_RESTORED_CACHES = originalRestoredCaches;
    }
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  it('records a successful restore and reuses it for the same key and paths', async () => {
    hashFilesSpy.mockResolvedValue('file_hash');
    restoreCacheSpy.mockResolvedValue('cache_key');

    await cacheRestore.restoreCache(
      versionSpec,
      packageManager,
      cacheDependencyPath
    );

    expect(setOutputSpy).toHaveBeenCalledWith('cache-hit', true);
    expect(core.exportVariable).toHaveBeenCalledWith(
      'SETUP_GO_RESTORED_CACHES',
      JSON.stringify([record(expectedPrimaryKey(), 'cache_key')])
    );
    await cacheRestore.restoreCache(
      versionSpec,
      packageManager,
      cacheDependencyPath
    );

    expect(restoreCacheSpy).toHaveBeenCalledTimes(1);
    expect(setOutputSpy).toHaveBeenLastCalledWith('cache-hit', true);
    expect(core.saveState).toHaveBeenLastCalledWith(
      'CACHE_RESULT',
      'cache_key'
    );
  });

  it('does not record a cache miss', async () => {
    hashFilesSpy.mockResolvedValue('file_hash');
    restoreCacheSpy.mockResolvedValue(undefined);

    await cacheRestore.restoreCache(
      versionSpec,
      packageManager,
      cacheDependencyPath
    );

    expect(core.exportVariable).not.toHaveBeenCalled();
  });

  it('skips restores whose paths overlap a previous restore', async () => {
    const root = path.resolve('cache_root');
    const child = path.join(root, 'child');
    const first = path.resolve('cache_a');
    const second = path.resolve('cache_b');
    const cases = [
      {
        requestedKey: 'different-key',
        previousPaths: [root],
        currentPaths: [root]
      },
      {
        requestedKey: 'different-key',
        previousPaths: [root],
        currentPaths: [child]
      },
      {
        requestedKey: 'different-key',
        previousPaths: [child],
        currentPaths: [root]
      },
      {
        requestedKey: expectedPrimaryKey(),
        previousPaths: [first, second],
        currentPaths: [second, first]
      },
      {
        requestedKey: expectedPrimaryKey(),
        previousPaths: cachePaths,
        currentPaths: [`${cacheDirectory}${path.sep}`, cacheDirectory]
      }
    ];

    for (const {requestedKey, previousPaths, currentPaths} of cases) {
      jest.clearAllMocks();
      hashFilesSpy.mockResolvedValue('file_hash');
      getCacheDirectoryPathSpy.mockResolvedValue(currentPaths);
      process.env.SETUP_GO_RESTORED_CACHES = JSON.stringify([
        record(requestedKey, 'matched-key', previousPaths)
      ]);

      await cacheRestore.restoreCache(
        versionSpec,
        packageManager,
        cacheDependencyPath
      );

      expect(restoreCacheSpy).not.toHaveBeenCalled();
      expect(setOutputSpy).toHaveBeenCalledWith('cache-hit', false);
      expect(core.saveState).not.toHaveBeenCalledWith(
        'CACHE_RESULT',
        'matched-key'
      );
      expect(core.exportVariable).not.toHaveBeenCalled();
    }
  });

  it('restores disjoint paths and preserves earlier records', async () => {
    const currentPaths = [`${path.resolve('cache_root-other')}${path.sep}`];
    hashFilesSpy.mockResolvedValue('file_hash');
    getCacheDirectoryPathSpy.mockResolvedValue(currentPaths);
    restoreCacheSpy.mockResolvedValue('cache_key');
    const previous = record('other-key', 'other-key', [
      path.resolve('cache_root')
    ]);
    process.env.SETUP_GO_RESTORED_CACHES = JSON.stringify([previous]);

    await cacheRestore.restoreCache(
      versionSpec,
      packageManager,
      cacheDependencyPath
    );

    expect(restoreCacheSpy).toHaveBeenCalledWith(
      currentPaths,
      expectedPrimaryKey()
    );
    expect(JSON.parse(process.env.SETUP_GO_RESTORED_CACHES!)).toEqual([
      previous,
      record(expectedPrimaryKey(), 'cache_key', currentPaths)
    ]);
  });

  it('warns and restores normally for invalid restore records', async () => {
    const invalidMarkers = [
      '{',
      '[{"requestedKey":"x","matchedKey":"y","cachePaths":["relative"]}]'
    ];

    for (const marker of invalidMarkers) {
      jest.clearAllMocks();
      hashFilesSpy.mockResolvedValue('file_hash');
      restoreCacheSpy.mockResolvedValue('cache_key');
      process.env.SETUP_GO_RESTORED_CACHES = marker;

      await cacheRestore.restoreCache(
        versionSpec,
        packageManager,
        cacheDependencyPath
      );

      expect(core.warning).toHaveBeenCalledWith(
        'Invalid SETUP_GO_RESTORED_CACHES: ignoring restore records.'
      );
      expect(restoreCacheSpy).toHaveBeenCalledTimes(1);
      expect(JSON.parse(process.env.SETUP_GO_RESTORED_CACHES!)).toEqual([
        record(expectedPrimaryKey(), 'cache_key')
      ]);
    }
  });
});
