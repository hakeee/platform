// Two type errors on purpose: checks.test.ts runs otel-tsc over this folder.
export const total: number = "three";

export function greet(person: { name: string }) {
  return person.nmae;
}
