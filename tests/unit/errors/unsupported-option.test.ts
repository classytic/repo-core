import { describe, expect, it } from 'vitest';
import { isUnsupportedOptionError, UnsupportedOptionError } from '../../../src/errors/index.js';

describe('UnsupportedOptionError', () => {
  it('names the option and operation and carries a closed code', () => {
    const err = new UnsupportedOptionError({
      option: 'ifVersion',
      operation: 'update',
      kit: 'pgkit',
    });
    expect(err).toMatchObject({
      name: 'UnsupportedOptionError',
      code: 'unsupported_option',
      status: 501,
      option: 'ifVersion',
      operation: 'update',
    });
    expect(err.message).toContain('pgkit: update() does not support `ifVersion`');
  });

  it('is recognised across copies by name and code, and not for a plain Error', () => {
    const foreign = Object.assign(new Error('x'), {
      name: 'UnsupportedOptionError',
      code: 'unsupported_option',
    });
    expect(isUnsupportedOptionError(foreign)).toBe(true);
    expect(isUnsupportedOptionError(new Error('unsupported_option'))).toBe(false);
    expect(isUnsupportedOptionError(undefined)).toBe(false);
  });
});
