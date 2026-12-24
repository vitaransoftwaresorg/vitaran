/** Roster rows uploaded with only a registration: blank, "Unknown", or digits (the reg) as name. */
export function isUnnamedStudent(name: string | null | undefined) {
  const value = (name ?? "").trim();
  return !value || /^unknown$/i.test(value) || /^\d+$/.test(value);
}
