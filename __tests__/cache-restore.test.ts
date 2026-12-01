import {jest, describe, it, expect, beforeEach, afterEach} from '@jest/globals';
import fs from 'fs';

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
  let infoSpy: jest.Mock<typeof core.info>;
  let setOutputSpy: jest.Mock<typeof core.setOutput>;

  const versionSpec = '1.13.1';
  const packageManager = 'default';
  const cacheDependencyPath = 'path';
  const cachePaths = ['cache_directory_path', 'cache_directory_path'];
  const ubuntuOsRelease = 'ID=ubuntu\nVERSION_ID="24.04"\n';

  beforeEach(() => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      GITHUB_WORKSPACE: '/test/workspace'
    });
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

    getCacheDirectoryPathSpy.mockResolvedValue(cachePaths);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    {
      scenario: 'uses ImageOS in preference to /etc/os-release',
      runnerOS: 'Linux',
      imageOS: 'ubuntu24',
      osRelease: ubuntuOsRelease,
      linuxVersion: 'ubuntu24-',
      osReleaseReads: 0
    },
    {
      scenario: 'uses the Ubuntu major version when ImageOS is unset',
      runnerOS: 'Linux',
      osRelease: ubuntuOsRelease,
      linuxVersion: 'ubuntu24-',
      osReleaseReads: 1
    },
    {
      scenario: 'omits the version when the Ubuntu version is missing',
      runnerOS: 'Linux',
      imageOS: ' ',
      osRelease: 'ID=ubuntu\n',
      linuxVersion: '',
      osReleaseReads: 1
    },
    {
      scenario: 'omits the version when /etc/os-release cannot be read',
      runnerOS: 'Linux',
      linuxVersion: '',
      osReleaseReads: 1
    },
    {
      scenario: 'omits the image version on macOS',
      runnerOS: 'macOS',
      imageOS: 'macos15',
      linuxVersion: '',
      osReleaseReads: 0
    }
  ])(
    '$scenario',
    async ({runnerOS, imageOS, osRelease, linuxVersion, osReleaseReads}) => {
      process.env.RUNNER_OS = runnerOS;
      if (imageOS === undefined) {
        delete process.env.ImageOS;
      } else {
        process.env.ImageOS = imageOS;
      }
      const readFileSyncSpy = jest
        .spyOn(fs, 'readFileSync')
        .mockImplementationOnce(() => {
          if (osRelease === undefined) {
            throw new Error('/etc/os-release not found');
          }
          return osRelease;
        });
      hashFilesSpy.mockResolvedValue('file_hash');
      restoreCacheSpy.mockResolvedValue(undefined);

      await cacheRestore.restoreCache(
        versionSpec,
        packageManager,
        cacheDependencyPath
      );

      expect(restoreCacheSpy).toHaveBeenCalledWith(
        cachePaths,
        `setup-go-${runnerOS}-${process.arch}-${linuxVersion}go-${versionSpec}-file_hash`
      );
      expect(
        readFileSyncSpy.mock.calls.filter(
          ([file]) => file === '/etc/os-release'
        )
      ).toHaveLength(osReleaseReads);
    }
  );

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
    restoreCacheSpy.mockImplementation(() => Promise.resolve(''));
    // Act + Assert
    await cacheRestore.restoreCache(
      versionSpec,
      packageManager,
      cacheDependencyPath
    );
    expect(infoSpy).toHaveBeenCalledWith('Cache is not found');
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
});
