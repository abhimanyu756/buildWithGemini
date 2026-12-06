import { describe, expect, it } from 'vitest';
import { normaliseCode } from '../src/retrieval/alarm.js';
import { l2normalize } from '../src/retrieval/embed.js';
import { rrf, truncateWords } from '../src/retrieval/hybrid.js';
import { tools } from '../src/tools/index.js';
import { toDeclaration } from '../src/tools/registry.js';
import { currentShift } from '../src/tools/read.js';

describe('alarm code normalisation', () => {
  it.each([['E217', 'E-217'], ['e 217', 'E-217'], ['E-217', 'E-217'], ['e_217', 'E-217'], ['a20', 'A-20'], ['P 02', 'P-02']])('%s -> %s', (i, o) => expect(normaliseCode(i)).toBe(o));
});

describe('retrieval helpers', () => {
  it('rrf rewards agreement across legs', () => {
    const s = rrf([[1, 2, 3], [2, 1], [9]]);
    expect(s.get(1)! + 0).toBeCloseTo(1 / 61 + 1 / 62);
    expect(s.get(2)).toBeCloseTo(1 / 62 + 1 / 61);
    expect(s.get(9)).toBeCloseTo(1 / 61);
  });
  it('l2normalize gives unit vectors', () => {
    const v = l2normalize([3, 4]);
    expect(Math.hypot(...v)).toBeCloseTo(1);
  });
  it('truncates long snippets to 120 words', () => {
    expect(truncateWords(Array(200).fill('w').join(' ')).split(' ').length).toBe(121);
  });
});

describe('tool catalogue', () => {
  it('has the 27 tools from the spec plus 3 operations tools', () => expect(tools.length).toBe(30));
  it('every declaration has an object schema and a description', () => {
    for (const t of tools) {
      const d = toDeclaration(t) as any;
      expect(d.parametersJsonSchema.type).toBe('object');
      expect(d.description.length).toBeGreaterThan(20);
    }
  });
  it('only confirm/cancel are blocking', () => {
    expect(tools.filter((t) => t.blocking).map((t) => t.name).sort()).toEqual(['cancel_action', 'confirm_action']);
  });
});

it('maps IST hours to shifts', () => {
  expect(currentShift(new Date('2026-12-05T04:00:00Z'))).toBe('A'); // 09:30 IST
  expect(currentShift(new Date('2026-12-05T10:00:00Z'))).toBe('B'); // 15:30 IST
  expect(currentShift(new Date('2026-12-05T18:00:00Z'))).toBe('C'); // 23:30 IST
});
