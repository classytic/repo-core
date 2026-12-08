/**
 * A write option the kit cannot honour, refused before the backend is touched.
 *
 * A guard option dropped in silence (`ifVersion` on a kit with no version column)
 * is a lost update that looks like success, so a kit without the capability throws
 * this instead. Branch with {@link isUnsupportedOptionError}; it survives two
 * repo-core copies in one graph.
 */
export class UnsupportedOptionError extends Error {
  readonly code = 'unsupported_option' as const;
  /** HTTP mapping: 501 Not Implemented, the backend lacks the capability. */
  readonly status = 501 as const;
  /** The refused option, e.g. `'ifVersion'`. */
  readonly option: string;
  /** The repository operation that received it, e.g. `'update'`. */
  readonly operation: string;

  constructor(opts: { option: string; operation: string; kit: string; hint?: string }) {
    super(
      `${opts.kit}: ${opts.operation}() does not support \`${opts.option}\`; refused rather than ` +
        `ignored${opts.hint ? `. ${opts.hint}` : ''}`,
    );
    this.name = 'UnsupportedOptionError';
    this.option = opts.option;
    this.operation = opts.operation;
  }
}

/** Duck-typed check that survives two repo-core copies, where `instanceof` fails. */
export function isUnsupportedOptionError(err: unknown): err is UnsupportedOptionError {
  return (
    err instanceof UnsupportedOptionError ||
    (typeof err === 'object' &&
      err !== null &&
      (err as { name?: unknown }).name === 'UnsupportedOptionError' &&
      (err as { code?: unknown }).code === 'unsupported_option')
  );
}
