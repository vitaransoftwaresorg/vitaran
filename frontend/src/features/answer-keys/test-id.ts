/** Add key used to fill PROGRAM[-xxxxxxxx]-C6-T1. Those are not real test IDs. */
const GENERATED_TEST_ID = /^[A-Z0-9_]+(?:-[a-f0-9]{8})?-C\d{1,2}-T\d{1,2}$/i;

export function enteredTestId(testId: string | null | undefined) {
  const value = testId?.trim() ?? "";
  return value && !GENERATED_TEST_ID.test(value) ? value : "";
}

export const TEST_ID_MIN_LENGTH = 6;
export const TEST_ID_MAX_LENGTH = 8;
/** @deprecated Prefer TEST_ID_MAX_LENGTH — kept for maxLength props. */
export const TEST_ID_LENGTH = TEST_ID_MAX_LENGTH;
export const TEST_ID_PATTERN = /^\d{6,8}$/;
export const TEST_ID_MESSAGE = "Test ID must be 6 to 8 digits.";

/** Keeps only digits, capped at 8, as the admin types. */
export const testIdDigits = (value: string) => value.replace(/\D/g, "").slice(0, TEST_ID_MAX_LENGTH);

type KeyType = "REGULAR" | "CUSTOMIZED" | string | null | undefined;
type ClassLevel = number | string | null | undefined;

const classDigits = (classLevel: ClassLevel) => {
  const level = Number(classLevel);
  return Number.isInteger(level) && level > 0 ? String(level).length : null;
};

const extraDigits = (type: KeyType) => (type === "CUSTOMIZED" ? 6 : 5);

/**
 * Regular keys: class · year(2) · program(1) · test(2) — 626306, class 10: 1026306.
 * Customized keys: class · year(2) · test(2) · program(2, 01–99) — 6260601, class 10: 10260601.
 * Without a class yet, both lengths for the type are allowed.
 */
export function testIdLengthsFor(type: KeyType, classLevel?: ClassLevel): number[] {
  const digits = classDigits(classLevel);
  const extra = extraDigits(type);
  return digits ? [digits + extra] : [1 + extra, 2 + extra];
}

export const testIdLengthFor = (type: KeyType, classLevel?: ClassLevel) =>
  Math.max(...testIdLengthsFor(type, classLevel));

const lengthText = (type: KeyType, classLevel?: ClassLevel) =>
  testIdLengthsFor(type, classLevel).join(" or ");

export const testIdPlaceholderFor = (type: KeyType, classLevel?: ClassLevel) => {
  const tenPlus = classDigits(classLevel) === 2;
  const example =
    type === "CUSTOMIZED" ? (tenPlus ? "10260601" : "6260601") : tenPlus ? "1026306" : "626306";
  return `${lengthText(type, classLevel)} digits, e.g. ${example}`;
};

export const testIdHintFor = (type: KeyType, classLevel?: ClassLevel) =>
  type === "CUSTOMIZED"
    ? `${lengthText(type, classLevel)} digits: class · year · test no (2) · program (01–99), e.g. 6260601 or 10260601.`
    : `${lengthText(type, classLevel)} digits: class · year · program · test no (2), e.g. 626306 or 1026306.`;

/** Same rule as the backend. Returns an error message, or null when it fits. */
export function testIdRuleError(testId: string, type: KeyType, classLevel?: ClassLevel) {
  const lengths = testIdLengthsFor(type, classLevel);
  const customized = type === "CUSTOMIZED";
  if (!/^\d+$/.test(testId) || !lengths.includes(testId.length)) {
    const where = classDigits(classLevel) ? ` for class ${Number(classLevel)}` : "";
    return `${customized ? "Customized school test IDs" : "Test IDs"}${where} must be ${lengthText(type, classLevel)} digits.`;
  }
  if (customized && testId.slice(-2) === "00") return "Program digits (last two) must be 01–99.";
  return null;
}

/** Digits only, capped at the length for this key type and class. */
export const testIdDigitsFor = (value: string, type: KeyType, classLevel?: ClassLevel) =>
  value.replace(/\D/g, "").slice(0, testIdLengthFor(type, classLevel));
