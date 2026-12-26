import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsIn, Matches } from 'class-validator';
import { INDIAN_STATES, canonicalStateName } from '../constants/indian-states';

/** An Indian state or union territory, stored by its proper name ("tamil nadu" -> "Tamil Nadu"). */
export const IsIndianState = () =>
  applyDecorators(
    Transform(({ value }) =>
      typeof value === 'string' ? (canonicalStateName(value) ?? value.trim()) : value,
    ),
    IsIn(
      INDIAN_STATES.map((s) => s.name),
      { message: 'state must be an Indian state or union territory' },
    ),
  );

/** A 6-digit PIN code; spaces are taken out ("400 001" -> "400001"). */
export const IsIndianPinCode = () =>
  applyDecorators(
    Transform(({ value }) => (typeof value === 'string' ? value.replace(/\s+/g, '') : value)),
    Matches(/^[1-9][0-9]{5}$/, { message: 'postalCode must be a 6-digit PIN code' }),
  );

/** Routrip runs in India only. */
export const IsIndia = () =>
  applyDecorators(
    Transform(({ value }) =>
      typeof value === 'string' && ['india', 'in', 'ind'].includes(value.trim().toLowerCase())
        ? 'India'
        : value,
    ),
    IsIn(['India'], { message: 'Routrip is only available in India' }),
  );
