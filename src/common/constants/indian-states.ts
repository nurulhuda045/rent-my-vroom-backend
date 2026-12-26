/**
 * Indian states and union territories with their GST state codes (the first
 * two digits of a GSTIN). Kept in step with merchant-web's copy.
 */
export const INDIAN_STATES: ReadonlyArray<{ name: string; gstCode: string }> = [
  { name: 'Andaman and Nicobar Islands', gstCode: '35' },
  { name: 'Andhra Pradesh', gstCode: '37' },
  { name: 'Arunachal Pradesh', gstCode: '12' },
  { name: 'Assam', gstCode: '18' },
  { name: 'Bihar', gstCode: '10' },
  { name: 'Chandigarh', gstCode: '04' },
  { name: 'Chhattisgarh', gstCode: '22' },
  { name: 'Dadra and Nagar Haveli and Daman and Diu', gstCode: '26' },
  { name: 'Delhi', gstCode: '07' },
  { name: 'Goa', gstCode: '30' },
  { name: 'Gujarat', gstCode: '24' },
  { name: 'Haryana', gstCode: '06' },
  { name: 'Himachal Pradesh', gstCode: '02' },
  { name: 'Jammu and Kashmir', gstCode: '01' },
  { name: 'Jharkhand', gstCode: '20' },
  { name: 'Karnataka', gstCode: '29' },
  { name: 'Kerala', gstCode: '32' },
  { name: 'Ladakh', gstCode: '38' },
  { name: 'Lakshadweep', gstCode: '31' },
  { name: 'Madhya Pradesh', gstCode: '23' },
  { name: 'Maharashtra', gstCode: '27' },
  { name: 'Manipur', gstCode: '14' },
  { name: 'Meghalaya', gstCode: '17' },
  { name: 'Mizoram', gstCode: '15' },
  { name: 'Nagaland', gstCode: '13' },
  { name: 'Odisha', gstCode: '21' },
  { name: 'Puducherry', gstCode: '34' },
  { name: 'Punjab', gstCode: '03' },
  { name: 'Rajasthan', gstCode: '08' },
  { name: 'Sikkim', gstCode: '11' },
  { name: 'Tamil Nadu', gstCode: '33' },
  { name: 'Telangana', gstCode: '36' },
  { name: 'Tripura', gstCode: '16' },
  { name: 'Uttar Pradesh', gstCode: '09' },
  { name: 'Uttarakhand', gstCode: '05' },
  { name: 'West Bengal', gstCode: '19' },
];

const BY_LOWER_NAME = new Map(INDIAN_STATES.map((s) => [s.name.toLowerCase(), s]));
// Common older or short spellings that merchants type.
const ALIASES: Record<string, string> = {
  'new delhi': 'Delhi',
  'nct of delhi': 'Delhi',
  'national capital territory of delhi': 'Delhi',
  orissa: 'Odisha',
  pondicherry: 'Puducherry',
  uttaranchal: 'Uttarakhand',
  'j&k': 'Jammu and Kashmir',
};

// ISO 3166-2:IN codes (what map search returns as the region code) and the
// codes on number plates, where they differ.
const CODES: Record<string, string> = {
  an: 'Andaman and Nicobar Islands',
  ap: 'Andhra Pradesh',
  ar: 'Arunachal Pradesh',
  as: 'Assam',
  br: 'Bihar',
  ch: 'Chandigarh',
  ct: 'Chhattisgarh',
  cg: 'Chhattisgarh',
  dh: 'Dadra and Nagar Haveli and Daman and Diu',
  dn: 'Dadra and Nagar Haveli and Daman and Diu',
  dd: 'Dadra and Nagar Haveli and Daman and Diu',
  dl: 'Delhi',
  ga: 'Goa',
  gj: 'Gujarat',
  hr: 'Haryana',
  hp: 'Himachal Pradesh',
  jk: 'Jammu and Kashmir',
  jh: 'Jharkhand',
  ka: 'Karnataka',
  kl: 'Kerala',
  la: 'Ladakh',
  ld: 'Lakshadweep',
  mp: 'Madhya Pradesh',
  mh: 'Maharashtra',
  mn: 'Manipur',
  ml: 'Meghalaya',
  mz: 'Mizoram',
  nl: 'Nagaland',
  or: 'Odisha',
  od: 'Odisha',
  py: 'Puducherry',
  pb: 'Punjab',
  rj: 'Rajasthan',
  sk: 'Sikkim',
  tn: 'Tamil Nadu',
  tg: 'Telangana',
  ts: 'Telangana',
  tr: 'Tripura',
  up: 'Uttar Pradesh',
  ut: 'Uttarakhand',
  uk: 'Uttarakhand',
  wb: 'West Bengal',
};

/** The state's proper name for a typed value ("tamil nadu" -> "Tamil Nadu"), or null if unknown. */
export function canonicalStateName(value: string): string | null {
  const key = value.trim().toLowerCase().replace(/\s+/g, ' ').replace(/ & /g, ' and ');
  const code = key.replace(/^in-/, '');
  const alias = ALIASES[key] ?? ALIASES[value.trim().toLowerCase()] ?? CODES[code];
  return BY_LOWER_NAME.get(alias ? alias.toLowerCase() : key)?.name ?? null;
}

export function gstCodeForState(name: string): string | null {
  return BY_LOWER_NAME.get(name.toLowerCase())?.gstCode ?? null;
}

/** False only when both are known and the GSTIN's first two digits aren't the state's code. */
export function gstinMatchesState(
  gstNumber: string | null | undefined,
  state: string | null | undefined,
) {
  if (!gstNumber || !state) return true;
  const expected = gstCodeForState(canonicalStateName(state) ?? state);
  return !expected || gstNumber.slice(0, 2) === expected;
}
