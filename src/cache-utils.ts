import * as cache from '@actions/cache';
import * as core from '@actions/core';
import * as exec from '@actions/exec';
import path from 'path';
import {
  supportedPackageManagers,
  PackageManagerInfo
} from './package-managers.js';

export const RESTORED_CACHES_ENV = 'SETUP_GO_RESTORED_CACHES';

export interface RestoredCache {
  requestedKey: string;
  matchedKey: string;
  cachePaths: string[];
}

export const getRestoredCaches = (): RestoredCache[] => {
  const serialized = process.env[RESTORED_CACHES_ENV];
  if (serialized === undefined) {
    return [];
  }

  let entries: unknown;
  try {
    entries = JSON.parse(serialized);
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error;
    }
    core.warning(`Invalid ${RESTORED_CACHES_ENV}: ignoring restore records.`);
    return [];
  }

  if (
    !Array.isArray(entries) ||
    !entries.every(
      (entry): entry is RestoredCache =>
        typeof entry === 'object' &&
        entry !== null &&
        'requestedKey' in entry &&
        typeof entry.requestedKey === 'string' &&
        entry.requestedKey.length > 0 &&
        'matchedKey' in entry &&
        typeof entry.matchedKey === 'string' &&
        entry.matchedKey.length > 0 &&
        'cachePaths' in entry &&
        Array.isArray(entry.cachePaths) &&
        entry.cachePaths.length > 0 &&
        entry.cachePaths.every(
          (cachePath: unknown) =>
            typeof cachePath === 'string' && path.isAbsolute(cachePath)
        )
    )
  ) {
    core.warning(`Invalid ${RESTORED_CACHES_ENV}: ignoring restore records.`);
    return [];
  }

  return entries;
};

export const normalizeCachePaths = (cachePaths: string[]): string[] =>
  cachePaths.map(cachePath => path.resolve(cachePath));

export const sameCachePaths = (left: string[], right: string[]): boolean =>
  left.length === right.length &&
  left.every(
    (cachePath, index) => path.relative(cachePath, right[index]) === ''
  );

export const cachePathsOverlap = (left: string[], right: string[]): boolean => {
  const contains = (parent: string, child: string): boolean => {
    const relative = path.relative(parent, child);
    return (
      relative === '' ||
      (relative !== '..' &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative))
    );
  };

  return left.some(leftPath =>
    right.some(
      rightPath =>
        contains(leftPath, rightPath) || contains(rightPath, leftPath)
    )
  );
};

export const getCommandOutput = async (toolCommand: string) => {
  let {stdout, stderr, exitCode} = await exec.getExecOutput(
    toolCommand,
    undefined,
    {ignoreReturnCode: true}
  );

  if (exitCode) {
    stderr = !stderr.trim()
      ? `The '${toolCommand}' command failed with exit code: ${exitCode}`
      : stderr;
    throw new Error(stderr);
  }

  return stdout.trim();
};

export const getPackageManagerInfo = async (packageManager: string) => {
  if (!supportedPackageManagers[packageManager]) {
    throw new Error(
      `It's not possible to use ${packageManager}, please, check correctness of the package manager name spelling.`
    );
  }
  const obtainedPackageManager = supportedPackageManagers[packageManager];

  return obtainedPackageManager;
};

export const getCacheDirectoryPath = async (
  packageManagerInfo: PackageManagerInfo
) => {
  const pathOutputs = await Promise.allSettled(
    packageManagerInfo.cacheFolderCommandList.map(async command =>
      getCommandOutput(command)
    )
  );

  const results = pathOutputs.map(item => {
    if (item.status === 'fulfilled') {
      return item.value;
    } else {
      core.info(`[warning]getting cache directory path failed: ${item.reason}`);
    }

    return '';
  });

  const cachePaths = results.filter(item => item);

  if (!cachePaths.length) {
    throw new Error(`Could not get cache folder paths.`);
  }

  return cachePaths;
};

export function isGhes(): boolean {
  const ghUrl = new URL(
    process.env['GITHUB_SERVER_URL'] || 'https://github.com'
  );

  const hostname = ghUrl.hostname.trimEnd().toUpperCase();
  const isGitHubHost = hostname === 'GITHUB.COM';
  const isGitHubEnterpriseCloudHost = hostname.endsWith('.GHE.COM');
  const isLocalHost = hostname.endsWith('.LOCALHOST');

  return !isGitHubHost && !isGitHubEnterpriseCloudHost && !isLocalHost;
}

export function isCacheFeatureAvailable(): boolean {
  if (cache.isFeatureAvailable()) {
    return true;
  }

  if (isGhes()) {
    core.warning(
      'Cache action is only supported on GHES version >= 3.5. If you are on version >=3.5 Please check with GHES admin if Actions cache service is enabled or not.'
    );
    return false;
  }

  core.warning(
    'The runner was not able to contact the cache service. Caching will be skipped'
  );
  return false;
}
