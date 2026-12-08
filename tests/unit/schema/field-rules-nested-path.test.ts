/**
 * A `fieldRules` key naming a nested path with a write or schema rule is refused: every helper
 * applies those by top-level name, so the rule would read as enforced and do nothing.
 */

import { describe, expect, it } from 'vitest';

import {
  assertFieldRulePaths,
  collectFieldsToOmit,
  getImmutableFields,
  getSystemManagedFields,
  mergeFieldRuleConstraints,
  NestedFieldRuleError,
  validateUpdateBody,
} from '../../../src/schema/field-rules.js';
import type { FieldRule, SchemaBuilderOptions } from '../../../src/schema/types.js';

const nested = (rule: Record<string, unknown>): SchemaBuilderOptions =>
  ({
    fieldRules: { status: { systemManaged: true }, 'items.status': rule },
  }) as SchemaBuilderOptions;

describe('schema/field-rules — nested rule keys', () => {
  it.each([
    ['systemManaged', { systemManaged: true }],
    ['immutable', { immutable: true }],
    ['immutableAfterCreate', { immutableAfterCreate: true }],
    ['optional', { optional: true }],
    ['nullable', { nullable: true }],
    ['enum', { enum: ['a'] }],
    ['maxLength', { maxLength: 3 }],
    ['an unknown flag', { readonly: true }],
  ])('refuses a dotted key carrying %s', (_label, rule) => {
    expect(() => assertFieldRulePaths(nested(rule).fieldRules)).toThrow(NestedFieldRuleError);
  });

  it('names the key, the flags and the code', () => {
    try {
      assertFieldRulePaths(nested({ systemManaged: true, nullable: true }).fieldRules);
      expect.unreachable('a nested write rule must throw');
    } catch (err) {
      expect(err).toBeInstanceOf(NestedFieldRuleError);
      const e = err as NestedFieldRuleError;
      expect(e.code).toBe('repo_core.field_rule.nested_path');
      expect(e.field).toBe('items.status');
      expect(e.flags).toEqual(['systemManaged', 'nullable']);
      expect(e.message).toContain("schemaOverrides['items']");
    }
  });

  it('every helper that reads rules refuses at schema-build time', () => {
    const options = nested({ systemManaged: true });
    expect(() => collectFieldsToOmit(options, 'create')).toThrow(NestedFieldRuleError);
    expect(() => collectFieldsToOmit(options, 'update')).toThrow(NestedFieldRuleError);
    expect(() => collectFieldsToOmit(options, 'response')).toThrow(NestedFieldRuleError);
    expect(() => getImmutableFields(options)).toThrow(NestedFieldRuleError);
    expect(() => getSystemManagedFields(options)).toThrow(NestedFieldRuleError);
    expect(() => validateUpdateBody({}, options)).toThrow(NestedFieldRuleError);
    // Refused even when the adapter has no schema bag to merge into.
    expect(() => mergeFieldRuleConstraints(null, options)).toThrow(NestedFieldRuleError);
    expect(() => mergeFieldRuleConstraints({ createBody: { properties: {} } }, options)).toThrow(
      NestedFieldRuleError,
    );
  });

  it('keeps read-side flags arc enforces by path segment, and top-level keys', () => {
    expect(() => assertFieldRulePaths({ 'secret.token': { hidden: true } })).not.toThrow();
    // `aggregable` is arc's flag (ArcFieldRule extends FieldRule); arc passes its rules as that subtype.
    const arcRules: Record<string, FieldRule & { aggregable?: boolean }> = {
      'stats.margin': { aggregable: false },
    };
    expect(() => assertFieldRulePaths(arcRules)).not.toThrow();
    expect(() => assertFieldRulePaths({ 'items.status': { systemManaged: false } })).not.toThrow();
    expect(() =>
      assertFieldRulePaths({ status: { systemManaged: true, nullable: true } }),
    ).not.toThrow();
    expect(
      collectFieldsToOmit({ fieldRules: { 'secret.token': { hidden: true } } }, 'response'),
    ).toEqual(new Set(['secret.token']));
  });
});
