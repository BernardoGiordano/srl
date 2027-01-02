/**
 * What "serve one srl application" is, in one declaration.
 *
 * Every server in this repository needs that answer, from the development server to the
 * host of a built artifact and the test runner's mount middleware.
 * Copied rather than shared, the same `toFilePath`, traversal refusal, directory
 * index and history fallback drift one commit at a time.
 *
 * `cli/origin/index.mjs` owns those rules. What is left for a caller to state is the
 * part that genuinely differs, and it is the four fields of `OriginOptions`.
 * ADR-0075.
 */

import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Stats } from 'node:fs';

/**
 * URL prefix to where it resolves. A file mount's target is an absolute directory
 * and the test runner's is another URL prefix, which is why this is a pair of strings
 * rather than a pair of directories.
 *
 * Order is the caller's and it matters. Resolution takes the first prefix that
 * matches, so a mount nested inside another must be declared before it, and `/`
 * matches everything and must be declared last.
 */
export type Mount = readonly [string, string];

/** Which mount claimed a path, and what was left of the path after the prefix. */
export interface MountMatch {
  prefix: string;
  target: string;
  /** Relative, with no leading slash: `core/reactive.js` for `/lib/core/reactive.js`. */
  rest: string;
}

/** What a transform is told about the request it may answer differently. */
export interface TransformContext {
  /** The requested path, not the resolved file: a history fallback has these disagree. */
  pathname: string;
  request: IncomingMessage;
  /** The resolved file's stats, already read. */
  stats: Stats;
}

/**
 * A body to send instead of the file on disk, plus whatever headers describe it
 * being different, such as `Content-Encoding: gzip` for the benchmark or nothing at
 * all for an injected script tag. `Content-Length` is the origin's to set.
 *
 * A transformed body carries no `ETag` unless one is stated here. The origin's own
 * validator is built from the file's size and mtime, and those describe the file
 * rather than what a transform made of it. A body that also depends on the adapter's
 * configuration would be revalidated against something that configuration does not
 * change. A transform that knows its bytes are a pure function of the file it was
 * handed may say so by setting `ETag` itself.
 */
export interface Representation {
  body: Buffer;
  headers?: Record<string, string>;
}

/** What one origin serves, and the four ways an adapter differs from another. */
export interface OriginOptions {
  mounts: ReadonlyArray<Mount>;
  /**
   * Hostnames this origin answers for beyond `localhost`, `*.localhost` and IP
   * literals. A request whose Host names anything else is refused 403 before any
   * route or mount sees it, which is what defeats DNS rebinding. ADR-0131.
   */
  allowedHosts?: ReadonlyArray<string>;
  /**
   * The document a navigation to a path with no file gets, which is an
   * application's `index.html`, absolute. Null serves 404 instead, which is what a
   * mount table with no application under it wants. A function answers the navigation
   * itself, which is how a host renders a page for each request.
   *
   * The deepest mount whose directory holds it is its mount, and it must stay inside
   * that mount once symlinks are resolved. A fallback no mount holds is 403.
   */
  fallback?:
    | string
    | ((request: IncomingMessage, response: ServerResponse, url: URL) => Promise<void> | void)
    | null;
  /**
   * Extra response headers for a static hit, such as a cache policy or a
   * Content-Security-Policy on the entry document. `Cache-Control: no-store` and
   * the file's own `Content-Type` are the defaults this replaces.
   *
   * This is where a 304 is bought. The origin already sends an `ETag` for a streamed
   * file and already answers `If-None-Match`. A policy of `no-store` means no
   * browser ever sends one, and `no-cache` means every reload does.
   */
  headers?: (pathname: string, file: string) => Record<string, string>;
  /**
   * Names the deploy these files belong to, as part of every file's `ETag`. Some packagers
   * give each file the same time, and two builds of a document often have the same size. A
   * browser would then keep the former one.
   */
  revision?: string;
  /**
   * A body to send in place of the file's own bytes, or null to stream the file.
   * The live-reload injection, the benchmark's gzip, the artifact suite's
   * deliberately tampered byte and its rewritten entry document are all this.
   */
  transform?: (
    file: string,
    context: TransformContext,
  ) => Promise<Representation | null> | Representation | null;
  /**
   * An adapter's own routes, consulted before anything static, which means before
   * the method check and before the mounts, because both are rules about files.
   *
   * `true` means the request was answered here. This is where the development
   * server's proxy and live-reload stream live, where the benchmark's harness page
   * and backend live, and where the artifact suite's injected modules live. It is
   * deliberately the only extension point of that kind, because ADR-0075's proxy
   * must stay one adapter's concern rather than an option every origin carries.
   */
  route?: (request: IncomingMessage, response: ServerResponse, url: URL) => Promise<boolean> | boolean;
}

/** The origin as a request handler, for a caller that owns its own server. */
export interface Origin {
  handle: (request: IncomingMessage, response: ServerResponse) => Promise<void>;
}

/** How `serveOrigin` binds. */
export interface ListenOptions {
  /** 0, the default, is an ephemeral port: what every test and the benchmark want. */
  port?: number;
  /** `127.0.0.1` by default. Null binds every interface and reaches the network. */
  host?: string | null;
  /**
   * How many milliseconds the answers under way may take to end once the origin closes.
   * None unless given, which is what a test wants.
   */
  grace?: number;
  /**
   * Called when a request handler throws. Return a body to send with the 500, or
   * nothing for the default. A benchmark wants the cause in the response, and a
   * development server wants it on its own stdout.
   */
  failed?: (cause: unknown, request: IncomingMessage) => string | void;
}

/** One prefix and the upstream it forwards to. */
export interface Upstream {
  prefix: string;
  origin: URL;
}

/** A bound origin. */
export interface RunningOrigin {
  url: string;
  port: number;
  server: Server;
  /** Stop listening and end every connection, an upgraded one included. */
  close: () => Promise<void>;
}
