/**
 * Module hooks that let Node import the library's source by its import-map prefixes.
 *
 * A browser resolves `@core/` through the page's import map, which Node doesn't read.
 * A suite registers this file before it imports a library module.
 */

import { pathToFileURL } from 'node:url';

import { LIB } from '../../package/interface.mjs';

const LIBRARY = `${pathToFileURL(LIB).href}/`;

/** @type {import('node:module').ResolveHook} */
export function resolve(specifier, context, nextResolve) {
  const match = /^@(core|auth|host)\/(.+)$/u.exec(specifier);
  return nextResolve(match === null ? specifier : `${LIBRARY}${String(match[1])}/${String(match[2])}`, context);
}
