import {jest, describe, it, expect, beforeEach, afterEach} from '@jest/globals';
import fs from 'fs';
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
import type {PackageManagerInfo} from '../src/package-managers.js';

describe('restoreCache', () => {
  let hashFilesSpy: jest.Mock<typeof glob.hashFiles>;
  let getCacheDirectoryPathSpy: jest.Mock<
    typeof cacheUtils.getCacheDirectoryPath
  >;
  let restoreCacheSpy: jest.Mock<typeof cache.restoreCache>;
  let infoSpy: jest.Mock<typeof core.info>;
  let setOutputSpy: jest.Mock<typeof core.setOutput>;

  const versionSpec = '1.13.1';
  const packageManager = 'default';
  const cacheDependencyPath = 'path';

  const marker = 'SETUP_GO_RESTORED_CACHE_PATHS';
  const normalizedFixture = (value: string) => {
    const resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  let originalMarker: string | undefined;

  let originalWorkspace: string | undefined;

  beforeEach(() => {
    originalWorkspace = process.env.GITHUB_WORKSPACE;
    process.env.GITHUB_WORKSPACE = '/test/workspace';
    //Arrange
    hashFilesSpy = glob.hashFiles as jest.Mock<typeof glob.hashFiles>;
    getCacheDirectoryPathSpy = cacheUtils.getCacheDirectoryPath as jest.Mock<
      typeof cacheUtils.getCacheDirectoryPath
    >;
    restoreCacheSpy = cache.restoreCache as jest.Mock<
      typeof cache.restoreCache
    >;
    infoSpy = core.info as jest.Mock<typeof core.info>;
    setOutputSpy = core.setOutput as jest.Mock<typeof core.setOutput>;

    originalMarker = process.env[marker];
    delete process.env[marker];
    jest.clearAllMocks();

    getCacheDirectoryPathSpy.mockImplementation(
      (PackageManager: PackageManagerInfo) => {
        return Promise.resolve([
          'cache_directory_path',
          'cache_directory_path'
        ]);
      }
    );
  });

  afterEach(() => {
    process.env.GITHUB_WORKSPACE = originalWorkspace;
    if (originalMarker === undefined) {
      delete process.env[marker];
    } else {
      process.env[marker] = originalMarker;
    }
    jest.restoreAllMocks();
  });

  it('should throw if dependency file path is not valid', async () => {
    // Arrange
    hashFilesSpy.mockImplementation(() => Promise.resolve(''));
    // Act + Assert
    await expect(
      cacheRestore.restoreCache(
        versionSpec,
        packageManager,
        cacheDependencyPath
      )
    ).rejects.toThrow(
      'Some specified paths were not resolved, unable to cache dependencies.'
    );
  });

  it('should inform if cache hit is not occurred', async () => {
    // Arrange
    hashFilesSpy.mockImplementation(() => Promise.resolve('file_hash'));
    restoreCacheSpy.mockResolvedValue(undefined);
    // Act + Assert
    await cacheRestore.restoreCache(
      versionSpec,
      packageManager,
      cacheDependencyPath
    );
    expect(infoSpy).toHaveBeenCalledWith('Cache is not found');
    expect(core.exportVariable).not.toHaveBeenCalled();
  });

  it('should set output if cache hit is occurred', async () => {
    // Arrange
    hashFilesSpy.mockImplementation(() => Promise.resolve('file_hash'));
    restoreCacheSpy.mockImplementation(() => Promise.resolve('cache_key'));
    // Act + Assert
    await cacheRestore.restoreCache(
      versionSpec,
      packageManager,
      cacheDependencyPath
    );
    expect(setOutputSpy).toHaveBeenCalledWith('cache-hit', true);
    expect(core.exportVariable).toHaveBeenCalledWith(
      marker,
      JSON.stringify([path.resolve('cache_directory_path')])
    );
  });

  it('should throw if dependency file is not found in workspace', async () => {
    jest.spyOn(fs, 'readdirSync').mockReturnValue(['main.go'] as any);

    await expect(
      cacheRestore.restoreCache(
        versionSpec,
        packageManager
        // No cacheDependencyPath
      )
    ).rejects.toThrow(
      'Dependencies file is not found in /test/workspace. Supported file pattern: go.mod'
    );
  });

  it('skips restore after an earlier success but preserves the save key', async () => {
    process.env[marker] = JSON.stringify([
      normalizedFixture('cache_directory_path')
    ]);
    hashFilesSpy.mockResolvedValue('file_hash');

    await cacheRestore.restoreCache(
      '1.22.0',
      packageManager,
      cacheDependencyPath
    );

    expect(restoreCacheSpy).not.toHaveBeenCalled();
    expect(setOutputSpy).toHaveBeenLastCalledWith('cache-hit', false);
    expect(core.saveState).toHaveBeenCalledWith(
      'CACHE_KEY',
      expect.stringContaining('go-1.22.0-file_hash')
    );
    expect(core.saveState).not.toHaveBeenCalledWith(
      'CACHE_RESULT',
      expect.anything()
    );
  });

  it('does not mark a failed restore as successful', async () => {
    hashFilesSpy.mockResolvedValue('file_hash');
    restoreCacheSpy.mockRejectedValueOnce(new Error('Restore failed'));

    await expect(
      cacheRestore.restoreCache(
        versionSpec,
        packageManager,
        cacheDependencyPath
      )
    ).rejects.toThrow('Restore failed');

    expect(core.exportVariable).not.toHaveBeenCalled();
  });

  it('restores into disjoint paths and retains the earlier paths', async () => {
    const previous = path.resolve('previous-cache');
    const current = path.resolve('current-cache');

    process.env[marker] = JSON.stringify([previous]);
    getCacheDirectoryPathSpy.mockResolvedValueOnce([current]);
    hashFilesSpy.mockResolvedValue('file_hash');
    restoreCacheSpy.mockResolvedValueOnce('cache_key');

    await cacheRestore.restoreCache(
      versionSpec,
      packageManager,
      cacheDependencyPath
    );

    expect(restoreCacheSpy).toHaveBeenCalledWith([current], expect.any(String));
    expect(core.exportVariable).toHaveBeenCalledWith(
      marker,
      JSON.stringify([previous, current])
    );
  });
});
