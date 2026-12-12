/** Rs/kg and Rs./kg are one measure. The farmer sees the measure once. */
export function measureUnit(unit: string): string {
  const compact = unit.trim().replace(/\s+/g, "");
  const measure = compact.replace(/^Rs\.?\//i, "");
  return measure || unit;
}

export function formatRupees(amount: number, unit: string): string {
  const rounded = Number.isInteger(amount) ? String(amount) : String(Math.round(amount * 100) / 100);
  return `Rs. ${rounded}/${measureUnit(unit)}`;
}
