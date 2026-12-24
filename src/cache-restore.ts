import * as cache from '@actions/cache';
import * as core from '@actions/core';
import * as glob from '@actions/glob';
import path from 'path';
import fs from 'fs';

import {State, Outputs} from './constants.js';
import {PackageManagerInfo} from './package-managers.js';
import {getCacheDirectoryPath, getPackageManagerInfo} from './cache-utils.js';

const RESTORED_PATHS = 'SETUP_GO_RESTORED_CACHE_PATHS';

const getRestoredPaths = (): Set<string> => {
  const marker = process.env[RESTORED_PATHS];
  if (marker === undefined) {
    return new Set();
  }

  let paths: unknown;
  try {
    paths = JSON.parse(marker);
  } catch {
    core.debug('Ignoring invalid JSON in the Go cache restore marker.');
    return new Set();
  }

  if (Array.isArray(paths) && paths.every(p => typeof p === 'string')) {
    return new Set(paths);
  }

  core.debug('Ignoring Go cache restore marker: expected an array of paths.');
  return new Set();
};

export const restoreCache = async (
  versionSpec: string,
  packageManager: string,
  cacheDependencyPath?: string
) => {
  const packageManagerInfo = await getPackageManagerInfo(packageManager);
  const platform = process.env.RUNNER_OS;
  const arch = process.arch;

  const cachePaths = await getCacheDirectoryPath(packageManagerInfo);

  const dependencyFilePath = cacheDependencyPath
    ? cacheDependencyPath
    : findDependencyFile(packageManagerInfo);
  const fileHash = await glob.hashFiles(dependencyFilePath);

  if (!fileHash) {
    throw new Error(
      'Some specified paths were not resolved, unable to cache dependencies.'
    );
  }

  const linuxVersion =
    process.env.RUNNER_OS === 'Linux' ? `${process.env.ImageOS}-` : '';
  const primaryKey = `setup-go-${platform}-${arch}-${linuxVersion}go-${versionSpec}-${fileHash}`;
  core.debug(`primary key is ${primaryKey}`);

  core.saveState(State.CachePrimaryKey, primaryKey);

  const restoredPaths = getRestoredPaths();
  const normalizedPaths = cachePaths.map(cachePath => {
    const resolved = path.resolve(cachePath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  });

  if (normalizedPaths.some(cachePath => restoredPaths.has(cachePath))) {
    core.info(
      'Skipping cache restore: a requested cache directory was already restored in this job.'
    );
    core.setOutput(Outputs.CacheHit, false);
    return;
  }

  const cacheKey = await cache.restoreCache(cachePaths, primaryKey);
  core.setOutput(Outputs.CacheHit, Boolean(cacheKey));

  if (!cacheKey) {
    core.info(`Cache is not found`);
    core.setOutput(Outputs.CacheHit, false);
    return;
  }

  core.saveState(State.CacheMatchedKey, cacheKey);
  for (const cachePath of normalizedPaths) {
    restoredPaths.add(cachePath);
  }
  core.exportVariable(RESTORED_PATHS, JSON.stringify([...restoredPaths]));
  core.info(`Cache restored from key: ${cacheKey}`);
};

const findDependencyFile = (packageManager: PackageManagerInfo) => {
  const dependencyFile = packageManager.dependencyFilePattern;
  const workspace = process.env.GITHUB_WORKSPACE!;
  const rootContent = fs.readdirSync(workspace);

  const goModFileExists = rootContent.includes(dependencyFile);
  if (!goModFileExists) {
    throw new Error(
      `Dependencies file is not found in ${workspace}. Supported file pattern: ${dependencyFile}`
    );
  }

  return path.join(workspace, dependencyFile);
};
