/** Add key used to fill PROGRAM[-xxxxxxxx]-C6-T1. Those are not real test IDs. */
const GENERATED_TEST_ID = /^[A-Z0-9_]+(?:-[a-f0-9]{8})?-C\d{1,2}-T\d{1,2}$/i;

export function enteredTestId(testId: string | null | undefined) {
  const value = testId?.trim() ?? "";
  return value && !GENERATED_TEST_ID.test(value) ? value : "";
}

export const TEST_ID_PATTERN = /^\d{6,8}$/;
export const TEST_ID_MESSAGE = "Test ID must be 6 to 8 digits";

/**
 * Regular keys: class · year(2) · program(1) · test(2) — 626306, class 10: 1026306.
 * Customized keys: class · year(2) · test(2) · program(2, 01–99) — 6260601, class 10: 10260601.
 */
export function testIdLengthFor(type: string | null | undefined, classLevel: number) {
  return String(classLevel).length + (type === "CUSTOMIZED" ? 6 : 5);
}

/** Returns an error message, or null when the test ID fits the key type and class. */
export function testIdRuleError(
  testId: string,
  type: string | null | undefined,
  classLevel: number,
) {
  const length = testIdLengthFor(type, classLevel);
  const customized = type === "CUSTOMIZED";
  if (!/^\d+$/.test(testId) || testId.length !== length) {
    return customized
      ? `Customized school test IDs for class ${classLevel} are ${length} digits: class, year, test no, program (01–99)`
      : `Test IDs for class ${classLevel} are ${length} digits`;
  }
  if (customized && testId.slice(-2) === "00") return "Program digits (last two) must be 01–99";
  return null;
}
