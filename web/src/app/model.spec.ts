/*
 * A model's price as the Model... form's list says it (the owner,
 * 2026-12-06: "also display the price if u can too"): OpenCode's, dollars
 * per million tokens, input/output.
 */
import { priceText } from './model';

describe('priceText', () => {
  it('writes whole dollars as they are, cents with two digits, and less than a cent or more digits with what it takes', () => {
    expect(priceText({ input: 8, output: 40 })).toBe('$8/$40');
    expect(priceText({ input: 2.5, output: 12.5 })).toBe('$2.50/$12.50');
    expect(priceText({ input: 0.1, output: 0.5 })).toBe('$0.10/$0.50');
    expect(priceText({ input: 0.075, output: 0.3 })).toBe('$0.075/$0.30');
    expect(priceText({ input: 0, output: 0.0375 })).toBe('$0/$0.0375');
    // the review of 1.4.4: three significant digits cut these
    expect(priceText({ input: 1.125, output: 12.345 })).toBe('$1.125/$12.345');
    expect(priceText({ input: 1234.567, output: 1000 })).toBe(
      '$1234.567/$1000',
    );
    // what a sum of floats leaves behind is not shown
    expect(priceText({ input: 0.1 + 0.2, output: 1 })).toBe('$0.30/$1');
  });
});
