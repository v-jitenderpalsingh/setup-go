import {jest, describe, it, expect, beforeEach, afterEach} from '@jest/globals';
import path from 'path';

jest.unstable_mockModule('@actions/cache', () => ({
  saveCache: jest.fn(),
  restoreCache: jest.fn(),
  isFeatureAvailable: jest.fn()
}));

jest.unstable_mockModule('@actions/core', () => ({
  info: jest.fn(),
  warning: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
  setFailed: jest.fn(),
  getInput: jest.fn(),
  getBooleanInput: jest.fn(),
  getState: jest.fn(),
  saveState: jest.fn()
}));

const realFs = (await import('fs')).default;
const fsExports = {...realFs, existsSync: jest.fn()};
jest.unstable_mockModule('fs', () => ({...fsExports, default: fsExports}));

// Import real cache-utils (with mocked @actions) before mocking it
const realCacheUtils = await import('../src/cache-utils.js');

jest.unstable_mockModule('../src/cache-utils.js', () => ({
  ...realCacheUtils,
  getCacheDirectoryPath: jest.fn()
}));

const cache = await import('@actions/cache');
const core = await import('@actions/core');
const fs = (await import('fs')).default;
const cacheUtils = await import('../src/cache-utils.js');
const {run} = await import('../src/cache-save.js');
const {State} = await import('../src/constants.js');

describe('cache-save', () => {
  const primaryKey = 'primary-key';
  const record = (
    requestedKey: string,
    matchedKey: string,
    paths: string[] = ['cache_directory_path', 'cache_directory_path']
  ) => ({
    requestedKey,
    matchedKey,
    cachePaths: paths.map(cachePath => path.resolve(cachePath))
  });

  let primaryKeyValue: string;

  let getBooleanInputSpy: jest.Mock<typeof core.getBooleanInput>;
  let getStateSpy: jest.Mock<typeof core.getState>;
  let infoSpy: jest.Mock<typeof core.info>;
  let warningSpy: jest.Mock<typeof core.warning>;
  let setFailedSpy: jest.Mock<typeof core.setFailed>;
  let saveCacheSpy: jest.Mock<typeof cache.saveCache>;
  let getCacheDirectoryPathSpy: jest.Mock<
    typeof cacheUtils.getCacheDirectoryPath
  >;
  let existsSpy: jest.Mock<typeof fs.existsSync>;
  let originalRestoredCaches: string | undefined;

  beforeEach(() => {
    originalRestoredCaches = process.env.SETUP_GO_RESTORED_CACHES;
    delete process.env.SETUP_GO_RESTORED_CACHES;

    primaryKeyValue = primaryKey;

    getBooleanInputSpy = core.getBooleanInput as jest.Mock<
      typeof core.getBooleanInput
    >;
    getBooleanInputSpy.mockReturnValue(true);

    getStateSpy = core.getState as jest.Mock<typeof core.getState>;
    getStateSpy.mockImplementation((key: string) => {
      if (key === State.CachePrimaryKey) {
        return primaryKeyValue;
      }
      return '';
    });

    infoSpy = core.info as jest.Mock<typeof core.info>;
    infoSpy.mockImplementation(() => undefined);

    warningSpy = core.warning as jest.Mock<typeof core.warning>;
    warningSpy.mockImplementation(() => undefined);

    setFailedSpy = core.setFailed as jest.Mock<typeof core.setFailed>;
    setFailedSpy.mockImplementation(() => undefined);

    saveCacheSpy = cache.saveCache as jest.Mock<typeof cache.saveCache>;
    saveCacheSpy.mockImplementation(() => Promise.resolve(0));

    getCacheDirectoryPathSpy = cacheUtils.getCacheDirectoryPath as jest.Mock<
      typeof cacheUtils.getCacheDirectoryPath
    >;
    getCacheDirectoryPathSpy.mockImplementation(() =>
      Promise.resolve(['cache_directory_path', 'cache_directory_path'])
    );

    existsSpy = fs.existsSync as jest.Mock<typeof fs.existsSync>;
    existsSpy.mockImplementation(() => true);
  });

  afterEach(() => {
    if (originalRestoredCaches === undefined) {
      delete process.env.SETUP_GO_RESTORED_CACHES;
    } else {
      process.env.SETUP_GO_RESTORED_CACHES = originalRestoredCaches;
    }
    jest.clearAllMocks();
  });

  it('does not save cache when the cache input is false', async () => {
    getBooleanInputSpy.mockReturnValue(false);

    await run();

    expect(saveCacheSpy).not.toHaveBeenCalled();
    expect(warningSpy).not.toHaveBeenCalled();
    expect(setFailedSpy).not.toHaveBeenCalled();
  });

  it('does not save after a primary-key hit for the same paths', async () => {
    process.env.SETUP_GO_RESTORED_CACHES = JSON.stringify([
      record('other-request', primaryKey)
    ]);

    await run();

    expect(saveCacheSpy).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledWith(
      `Cache hit occurred on the primary key ${primaryKey} for these paths, not saving cache.`
    );
  });

  it('saves after a partial hit or a hit for different paths', async () => {
    const records = [
      record(primaryKey, 'matched-key'),
      record('other-request', primaryKey, [
        'cache_directory_path/child',
        'cache_directory_path/child'
      ])
    ];

    for (const restoredCache of records) {
      jest.clearAllMocks();
      process.env.SETUP_GO_RESTORED_CACHES = JSON.stringify([restoredCache]);

      await run();

      expect(saveCacheSpy).toHaveBeenCalledTimes(1);
    }
  });

  it('warns and saves when the marker is invalid', async () => {
    process.env.SETUP_GO_RESTORED_CACHES = '{';

    await run();

    expect(warningSpy).toHaveBeenCalledWith(
      'Invalid SETUP_GO_RESTORED_CACHES: ignoring restore records.'
    );
    expect(saveCacheSpy).toHaveBeenCalled();
  });

  it('saves when no primary-key restore was recorded', async () => {
    await run();

    expect(saveCacheSpy).toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledWith(
      `Cache saved with the key: ${primaryKey}`
    );
    expect(warningSpy).not.toHaveBeenCalled();
    expect(setFailedSpy).not.toHaveBeenCalled();
  });
});
