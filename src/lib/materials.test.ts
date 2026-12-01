import { describe, it, expect } from 'vitest';

import { describeMetal as dm, makingName, metalCostName } from './materials';
describe('silver with gold (a men\'s ring)', () => {
  it('reads as silver with gold, karated by its gold', () => {
    expect(dm('gold', '21k', true)).toBe('Silver with Gold (21K)');
    expect(dm('gold', '21k')).toBe('Gold (21K)');
    expect(dm('silver', null, true)).toBe('925 Sterling Silver');
  });
  it('names the bill lines as the shop writes them', () => {
    expect(metalCostName('gold')).toBe('Gold');
    expect(makingName({ metalType: 'gold', silverWithGold: true })).toBe('Silver + Making');
    expect(makingName({ metalType: 'gold' })).toBe('Making');
    expect(makingName({ metalType: 'gold', makingLabel: 'Making + Polish' })).toBe('Making + Polish');
  });
});
