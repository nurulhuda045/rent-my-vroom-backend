import { canonicalStateName, gstinMatchesState } from './indian-states';

describe('Indian states', () => {
  it('finds the proper name for typed or older spellings', () => {
    expect(canonicalStateName(' tamil  nadu ')).toBe('Tamil Nadu');
    expect(canonicalStateName('Orissa')).toBe('Odisha');
    expect(canonicalStateName('New Delhi')).toBe('Delhi');
    expect(canonicalStateName('Jammu & Kashmir')).toBe('Jammu and Kashmir');
    expect(canonicalStateName('MH')).toBe('Maharashtra');
    expect(canonicalStateName('IN-TG')).toBe('Telangana');
    expect(canonicalStateName('California')).toBeNull();
  });

  it('checks a GSTIN against the state code', () => {
    expect(gstinMatchesState('27AAPFU0939F1ZV', 'Maharashtra')).toBe(true);
    expect(gstinMatchesState('27AAPFU0939F1ZV', 'Karnataka')).toBe(false);
    expect(gstinMatchesState('27AAPFU0939F1ZV', 'Somewhere old')).toBe(true);
    expect(gstinMatchesState(null, 'Karnataka')).toBe(true);
  });
});
