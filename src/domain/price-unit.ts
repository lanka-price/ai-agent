/** Same measure written two ways in the price table. This does not convert kg to another unit. */
export function equivalentUnits(unit: string): string[] {
  const compact = unit.trim().toLowerCase().replace(/\s+/g, "");
  const measure = compact.replace(/^rs\.?\//, "");
  if (measure === "kg" && (compact === "kg" || compact.startsWith("rs"))) return ["Rs/kg", "Rs./kg"];
  if ((measure === "egg" || compact.endsWith("/egg")) && (compact === "egg" || compact.startsWith("rs"))) return ["Rs/egg", "Rs./egg"];
  return [unit];
}
