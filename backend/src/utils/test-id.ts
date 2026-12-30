/** Add key used to fill PROGRAM[-xxxxxxxx]-C6-T1. Those are not real test IDs. */
const GENERATED_TEST_ID = /^[A-Z0-9_]+(?:-[a-f0-9]{8})?-C\d{1,2}-T\d{1,2}$/i;

export function enteredTestId(testId: string | null | undefined) {
  const value = testId?.trim() ?? "";
  return value && !GENERATED_TEST_ID.test(value) ? value : "";
}

export const TEST_ID_PATTERN = /^\d{6,8}$/;
export const TEST_ID_MESSAGE = "Test ID must be 6 to 8 digits";

/** Customized test IDs are always 8 digits — class is always written as 2 digits. */
const CUSTOMIZED_LENGTH = 8;

/**
 * Regular keys: class · year(2) · program(1) · test(2) — 626306, class 10: 1026306.
 * Customized keys: class (2) · year (2) · school (2, 01–99) · test no (2) — 06260105.
 * Class is always 2 digits for customized keys, so the length never depends on
 * whether the class is 6–9 or 10 — always 8 digits.
 */
export function testIdLengthFor(type: string | null | undefined, classLevel: number) {
  if (type === "CUSTOMIZED") return CUSTOMIZED_LENGTH;
  return String(classLevel).length + 5;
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
      ? `Customized school test IDs are ${length} digits: class (2), year (2), school (01–99), test no (2)`
      : `Test IDs for class ${classLevel} are ${length} digits`;
  }
  if (customized && testId.slice(4, 6) === "00") {
    return "School digits (digits 5–6) must be 01–99";
  }
  return null;
}
