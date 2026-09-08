import { createHash } from 'node:crypto';
export class BusinessError extends Error {
  constructor(
    readonly code: string,
    readonly statusCode = 409,
  ) {
    super(code);
  }
}
export function object(
  value: unknown,
  allowed?: readonly string[],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BusinessError('invalid_schema', 400);
  const result = value as Record<string, unknown>;
  if (allowed && Object.keys(result).some((key) => !allowed.includes(key)))
    throw new BusinessError('invalid_schema', 400);
  return result;
}
export function text(value: unknown, max = 512): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[\u0000-\u001f\u007f]/u.test(value)
  )
    throw new BusinessError('invalid_schema', 400);
  return value;
}
export function integer(value: unknown, min = 0, max = 2147483647): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    throw new BusinessError('invalid_schema', 400);
  return value;
}
export function choice<T extends string>(
  value: unknown,
  values: readonly T[],
): T {
  if (typeof value !== 'string' || !values.includes(value as T))
    throw new BusinessError('invalid_schema', 400);
  return value as T;
}
export function timestamp(value: unknown): string {
  const input = text(value, 64);
  if (!Number.isFinite(Date.parse(input)))
    throw new BusinessError('invalid_schema', 400);
  return new Date(input).toISOString();
}
export function stringArray(value: unknown, max = 100): string[] {
  if (!Array.isArray(value) || value.length > max)
    throw new BusinessError('invalid_schema', 400);
  return value.map((v) => text(v));
}
export function stableHash(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
export const unresolvedStates = [
  'prechecking',
  'sending',
  'awaiting_external',
  'confirming',
  'outcome_unknown',
] as const;
