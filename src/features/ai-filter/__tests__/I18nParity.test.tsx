import { describe, it, expect } from 'vitest';
import { en } from '@/core/i18n/en';
import { uk } from '@/core/i18n/uk';

function flattenTranslationLeaves(
  obj: Record<string, unknown>,
  prefix = '',
): Record<string, string> {
  const out: Record<string, string> = {};

  for (const [key, val] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof val === 'string') {
      out[fullKey] = val;
    } else if (typeof val === 'object' && val !== null && !Array.isArray(val)) {
      Object.assign(
        out,
        flattenTranslationLeaves(val as Record<string, unknown>, fullKey),
      );
    } else {
      throw new Error(`Unexpected non-string leaf at translation key "${fullKey}"`);
    }
  }

  return out;
}

function extractInterpolationPlaceholders(template: string): string[] {
  const matches = template.match(/\{\{[^}]+\}\}/g) ?? [];
  return Array.from(new Set(matches)).sort();
}

describe('i18n Parity — Recursive EN / UK Key & Interpolation Verification', () => {
  it('maintains 100% recursive key parity and non-empty strings across en.ts and uk.ts (including aiFilter)', () => {
    const enLeaves = flattenTranslationLeaves(en as unknown as Record<string, unknown>);
    const ukLeaves = flattenTranslationLeaves(uk as unknown as Record<string, unknown>);

    const enKeys = Object.keys(enLeaves).sort();
    const ukKeys = Object.keys(ukLeaves).sort();

    expect(enKeys).toEqual(ukKeys);
    expect(enKeys.some((k) => k.startsWith('aiFilter.'))).toBe(true);
    expect(enLeaves['profiles.ruleTransfer.categories.aiFilterRules']).toBeTruthy();
    expect(ukLeaves['profiles.ruleTransfer.categories.aiFilterRules']).toBeTruthy();

    for (const key of enKeys) {
      expect(enLeaves[key].trim().length, `Empty EN string for ${key}`).toBeGreaterThan(0);
      expect(ukLeaves[key].trim().length, `Empty UK string for ${key}`).toBeGreaterThan(0);
    }
  });

  it('matches every {{interpolation}} placeholder identically between EN and UK', () => {
    const enLeaves = flattenTranslationLeaves(en as unknown as Record<string, unknown>);
    const ukLeaves = flattenTranslationLeaves(uk as unknown as Record<string, unknown>);

    for (const key of Object.keys(enLeaves)) {
      const enVars = extractInterpolationPlaceholders(enLeaves[key]);
      const ukVars = extractInterpolationPlaceholders(ukLeaves[key]);
      expect(
        ukVars,
        `Interpolation mismatch on "${key}": EN=${JSON.stringify(enVars)} vs UK=${JSON.stringify(ukVars)}`,
      ).toEqual(enVars);
    }
  });
});