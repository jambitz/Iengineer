export interface VoicePhrase {
  id: string;
  text: string;
}

const FIXED_PHRASES: VoicePhrase[] = [
  { id: "car-left", text: "Car left" },
  { id: "car-right", text: "Car right" },
  { id: "three-wide", text: "Three wide" },
  { id: "two-cars-left", text: "Two cars left" },
  { id: "two-cars-right", text: "Two cars right" },
  { id: "clear", text: "Clear" },
  { id: "yellow-flag", text: "Yellow" },
  { id: "blue-flag", text: "Blue flag" },
  { id: "white-flag", text: "White flag" },
  { id: "checkered-flag", text: "Checkered flag" },
  { id: "mandatory-repair", text: "Mandatory repair" },
  { id: "box", text: "Box" },
  { id: "last-lap", text: "Last lap" },
  { id: "laps-remaining", text: "Laps remaining" },
  { id: "lap-remaining", text: "lap remaining" },
  { id: "gap-ahead", text: "Gap ahead" },
  { id: "gap-behind", text: "Gap behind" },
  { id: "catch-ahead", text: "Catch ahead" },
  { id: "catch-behind", text: "Catch behind" },
  { id: "battle-ahead", text: "Battle ahead" },
  { id: "battle-behind", text: "Battle behind" },
  { id: "fuel-low", text: "Fuel low" },
  { id: "fuel", text: "Fuel" },
  { id: "about", text: "About" },
  { id: "seconds", text: "Seconds" },
  { id: "laps", text: "Laps" },
  { id: "liters", text: "Liters" },
  { id: "point", text: "Point" },
  { id: "halfway", text: "Halfway" },
  { id: "incident-points", text: "Incident points" },
  { id: "lap-time", text: "Lap time" },
  { id: "personal-best", text: "Personal best" },
  { id: "position", text: "Position" },
  { id: "to-pole", text: "To pole" },
];

const NUMBER_WORDS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
] as const;

const TENS_WORDS = [
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
] as const;

export const VOICE_PHRASES: readonly VoicePhrase[] = [
  ...FIXED_PHRASES,
  ...NUMBER_WORDS.map((text, value) => ({ id: `number-${value}`, text })),
  ...TENS_WORDS.map((text, index) => ({ id: `number-${(index + 2) * 10}`, text })),
  { id: "number-hundred", text: "Hundred" },
];

export function phraseIdsForNumber(value: number): string[] {
  if (!Number.isInteger(value) || value < 0 || value > 999) {
    throw new RangeError("number must be an integer between 0 and 999");
  }
  if (value < 20) {
    return [`number-${value}`];
  }
  if (value < 100) {
    const tens = Math.floor(value / 10) * 10;
    const remainder = value % 10;
    return remainder === 0 ? [`number-${tens}`] : [`number-${tens}`, `number-${remainder}`];
  }

  const hundreds = Math.floor(value / 100);
  const remainder = value % 100;
  return [
    `number-${hundreds}`,
    "number-hundred",
    ...(remainder === 0 ? [] : phraseIdsForNumber(remainder)),
  ];
}

export function phraseIdsForNumberWithTenths(value: number): string[] {
  if (!Number.isFinite(value) || value < 0 || value > 999.9) {
    throw new RangeError("number must be between 0 and 999.9");
  }
  const tenths = Math.round(value * 10);
  const whole = Math.floor(tenths / 10);
  const fraction = tenths % 10;
  return [
    ...phraseIdsForNumber(whole),
    ...(fraction === 0 ? [] : ["point", ...phraseIdsForNumber(fraction)]),
  ];
}

/** `92.4` -> "one thirty two point four"; under a minute, seconds only. */
export function phraseIdsForLapTime(seconds: number): string[] {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds >= 3600) {
    throw new RangeError("lap time must be between 0 and 3600 seconds");
  }
  const tenths = Math.round(seconds * 10);
  const minutes = Math.floor(tenths / 600);
  const whole = Math.floor((tenths % 600) / 10);
  return [
    ...(minutes === 0 ? [] : phraseIdsForNumber(minutes)),
    ...(minutes > 0 && whole < 10 ? ["number-0"] : []),
    ...phraseIdsForNumber(whole),
    "point",
    ...phraseIdsForNumber(tenths % 10),
  ];
}
