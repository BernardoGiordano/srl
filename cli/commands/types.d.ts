import type { Upstream } from '../origin/forwarding.mjs';

/** One line of help for each word a flag or an argument may be. */
type Choices = Readonly<Record<string, string>>;

/** Help is Markdown. The terminal drops the backticks. */
interface FlagFacts {
  readonly help: string;
  /** Every value counts, in the order given. Without it the last one does. */
  readonly repeats?: true;
  readonly required?: true;
  /** At least one of these flags has to be there too. */
  readonly needs?: readonly string[];
  /** None of these flags may be there too. It holds from either side. */
  readonly excludes?: readonly string[];
}

export type Flag = FlagFacts &
  (
    | { readonly type: 'switch' }
    | { readonly type: 'text'; readonly value: string; readonly default?: string }
    | {
        readonly type: 'number';
        readonly value: string;
        readonly range: readonly [least: number, most: number];
        readonly default?: number;
      }
    | { readonly type: 'choice'; readonly choices: Choices; readonly default?: string }
    /** `<prefix>=<origin>`, read by `parseUpstream`. */
    | { readonly type: 'upstream' }
  );

export interface Argument {
  readonly help: string;
  /** The words it may be, for an argument that is `reported`. */
  readonly choices?: Choices;
  readonly optional?: true;
  /** Takes every word that is left. Only the last argument can. */
  readonly repeats?: true;
  /**
   * The command answers a missing or an unknown word itself, as a finding with a code of its
   * own. The reader hands over what was written.
   */
  readonly reported?: true;
}

export interface Command {
  /** One sentence, for a list of commands. */
  readonly summary: string;
  /** What the flags don't say. Paragraphs are split by an empty line. */
  readonly about?: string;
  readonly arguments?: Readonly<Record<string, Argument>>;
  readonly flags?: Readonly<Record<string, Flag>>;
  /** At least one of these flags has to be there. */
  readonly anyOf?: readonly string[];
  /**
   * The code of the finding that refuses a command line under `--json`, for a command whose
   * JSON is a list of findings.
   */
  readonly refusalCode?: string;
}

/** A command whose first word names which of several to run. */
export interface CommandGroup {
  readonly summary: string;
  readonly about?: string;
  readonly commands: Readonly<Record<string, Command & { readonly alias?: string }>>;
  readonly refusalCode?: string;
}

/** A command of `srl`. */
export type SrlCommand = (Command | CommandGroup) & {
  /** The module that runs it, from `cli/`. */
  readonly module: string;
  /** Its heading in `srl --help`. */
  readonly topic: 'Project' | 'Development' | 'Checks' | 'Delivery' | 'Release' | 'Integration';
  readonly alias?: string;
};

type FlagValue<F> = F extends { type: 'switch' }
  ? boolean
  : F extends { type: 'number' }
    ? number
    : F extends { type: 'upstream' }
      ? Upstream
      : F extends { choices: infer C }
        ? Extract<keyof C, string>
        : string;

type FlagValues<F> = {
  [K in keyof F]: F[K] extends { repeats: true }
    ? FlagValue<F[K]>[]
    : F[K] extends { type: 'switch' } | { required: true } | { default: unknown }
      ? FlagValue<F[K]>
      : FlagValue<F[K]> | undefined;
};

type ArgumentValues<A> = {
  [K in keyof A]: A[K] extends { repeats: true }
    ? string[]
    : A[K] extends { optional: true } | { reported: true }
      ? string | undefined
      : string;
};

type CommandLine<C> = (C extends { flags: infer F } ? FlagValues<F> : object) &
  (C extends { arguments: infer A } ? ArgumentValues<A> : object);

/**
 * What a command was asked, by the names its declaration gives its flags and arguments. A
 * group adds `command`, the one it was asked for.
 */
export type Line<C> = C extends { commands: infer S }
  ? { [K in keyof S]: { command: K } & CommandLine<S[K]> }[keyof S]
  : CommandLine<C>;

/** The line of a command that is named in a table, or of a declaration. */
export type LineOf<Table, C> = C extends keyof Table ? Line<Table[C]> : Line<C>;

/** One of the three ways a command line can be read. */
export type Reading<C> =
  | { readonly line: Line<C> }
  | { readonly help: string }
  | { readonly refusal: string; readonly name: string };
