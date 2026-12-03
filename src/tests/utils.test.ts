import { describe, it, expect } from 'vitest';
import { cn } from '#lib/utils.ts';

describe('cn', () => {
  it('joins conditional classes', () => {
    expect(cn('a', false && 'b', { c: true, d: false }, ['e'])).toBe('a c e');
  });

  it('lets later Tailwind classes win conflicts', () => {
    expect(cn('px-2 py-1 bg-red-500', 'px-4', 'bg-blue-500')).toBe('py-1 px-4 bg-blue-500');
  });
});
