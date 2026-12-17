import type { PilotTask } from "./pilot-tasks";

type Scorer = PilotTask["scorer"];
type Example = readonly [prompt: string, scorer: Scorer];
const answer = (expected: string): Scorer => ({ kind: "exact", expected });
const numeric = (expected: number): Scorer => ({ kind: "numeric", expected });
const json = (expected: Extract<Scorer, { kind: "json" }>["expected"]): Scorer => ({ kind: "json", expected });

function pair(category: PilotTask["category"], name: string, split: PilotTask["split"], first: Example, second: Example): PilotTask[] {
  const family = `panel/${category}/${name}`;
  return [first, second].map(([prompt, scorer], index) => ({
    id: `${family}/${index + 1}`, family, category, split, prompt, scorer, difficulty: "medium",
    outputFormat: scorer.kind === "json" ? "json" : scorer.kind === "numeric" ? "number" : "plain",
  }));
}

/** Authored text-only tasks. Freeze whole task families before measuring any model. */
export const panelTasks: readonly PilotTask[] = [
  ...pair("math", "unit-conversion", "train",
    ["A distance is 2.4 kilometers. How many meters is that? Reply with the number only.", numeric(2400)],
    ["A bottle contains 0.75 liters. How many milliliters is that? Reply with the number only.", numeric(750)]),
  ...pair("math", "fraction-remainder", "train",
    ["A carton started with 45 eggs. One third were sold and then 8 more were sold. How many remain? Reply with the number only.", numeric(22)],
    ["A roll held 72 meters of ribbon. One quarter was used, and another 5 meters were cut. How many meters remain? Reply with the number only.", numeric(49)]),
  ...pair("math", "flat-fee", "development",
    ["A courier charges a fixed 7 dollars plus 3 dollars per parcel. The total was 31 dollars. How many parcels were sent? Reply with the number only.", numeric(8)],
    ["A venue charges 20 dollars plus 6 dollars per attendee. The total is 74 dollars. How many attended? Reply with the number only.", numeric(9)]),
  ...pair("math", "elapsed", "development",
    ["A trip started at 08:45 and ended at 10:12 the same day. How many minutes elapsed? Reply with the number only.", numeric(87)],
    ["An oven ran from 23:42 to 00:16 the next day. How many minutes did it run? Reply with the number only.", numeric(34)]),
  ...pair("math", "least-common-multiple", "test",
    ["Two signals flash together now, then every 6 and 14 minutes respectively. How many minutes until they next flash together? Reply with the number only.", numeric(42)],
    ["Two machines start now and restart every 9 and 15 minutes respectively. How many minutes until the next simultaneous start? Reply with the number only.", numeric(45)]),

  ...pair("reasoning", "loop-trace", "train",
    ["What does Python print? x = 1; then for n in [2, 4, 3] update x = x * 2 + n. Then print(x). Reply with the integer only.", numeric(27)],
    ["Set n = 2. Repeat three times: replace n by n * 3 minus 1. What is n after all three repetitions? Reply with the integer only.", numeric(41)]),
  ...pair("reasoning", "order-chain", "train",
    ["Bea arrived earlier than Chen and after Ana. Who arrived last among those three? Reply with the name only.", answer("Chen")],
    ["B and C finished after D. C finished before A, and A finished before B. Who finished second? Reply with its letter only.", answer("C")]),
  ...pair("reasoning", "sql-trace", "development",
    ["SQL table t has rows (id, n): (1, 2), (2, NULL), (3, 5). What number does SELECT COUNT(n) FROM t return? Reply with the integer only.", numeric(2)],
    ["SQL table t has columns (name, points) and rows ('a', 2), ('a', 7), ('b', 5). What number does SELECT SUM(points) FROM t WHERE name = 'a' return? Reply with the integer only.", numeric(9)]),
  ...pair("reasoning", "logic-filter", "development",
    ["A green ticket grants entry only if it was issued today. All blue tickets grant entry. Lee has yesterday's green ticket and today's blue ticket. Does Lee have a ticket that grants entry? Reply yes or no in lower case.", answer("yes")],
    ["An order qualifies only if it contains at least one book and no food. Order X has a notebook, a book, and a sandwich. Does it qualify? Reply yes or no in lower case.", answer("no")]),
  ...pair("reasoning", "equivalence", "test",
    ["For a Boolean input b, expression X is NOT (NOT b) and expression Y is b. Do they always agree? Reply yes or no in lower case.", answer("yes")],
    ["For Boolean inputs a and b, does a OR b always equal a AND b? Reply yes or no in lower case.", answer("no")]),

  ...pair("formatting", "kv-object", "train",
    ["Convert title=Radar and pages=12 to a raw JSON object with keys title and pages. Use a number for pages.", json({ title: "Radar", pages: 12 })],
    ["Write a raw JSON object for item=tray and inStock=false. Use a JSON boolean for inStock.", json({ item: "tray", inStock: false })]),
  ...pair("formatting", "delimited-line", "train",
    ["Return these strings exactly in the given order, joined by a pipe with no spaces: MN, Q, RV. Reply with the line only.", answer("MN|Q|RV")],
    ["Return these three strings exactly in the given order, joined with commas and no spaces: oak, elm, yew. Reply with the line only.", answer("oak,elm,yew")]),
  ...pair("formatting", "null-boolean", "development",
    ["Return raw JSON with keys enabled, retries, and note. Use Boolean true, the number 0, and null respectively.", json({ enabled: true, retries: 0, note: null })],
    ["Return raw JSON with key archived set to Boolean false and key count set to null. Use the JSON literal types.", json({ archived: false, count: null })]),
  ...pair("formatting", "string-escape", "development",
    ['Return a raw JSON object with a single key label. The value is this exact three-character string: A"B', json({ label: 'A"B' })],
    ["Return a raw JSON array with two strings: the first has exactly one backslash character and the second is the word end.", json(["\\", "end"])]),
  ...pair("formatting", "nested-object", "test",
    ["Return raw JSON with one key user, whose value is an object containing id as number 7 and active as Boolean true.", json({ user: { id: 7, active: true } })],
    ["Return raw JSON with one key groups, whose value is an empty array.", json({ groups: [] })]),

  ...pair("extraction", "lookup", "train",
    ["Inventory table: cup shelf 3, bowl shelf 5, plate shelf 2. Which shelf holds the bowl? Reply with the number only.", numeric(5)],
    ["Directory: Cedar has extension 420, Pine has 418, Ash has 421. Return the extension for Ash. Reply with the number only.", numeric(421)]),
  ...pair("extraction", "proper-name", "train",
    ["Mara booked the room. Taro brought projector cables. Lena took notes. Who brought the cables? Reply with just their name.", answer("Taro")],
    ["Dev met the driver and Nuri signed the receipt. Faye stacked boxes. Who signed the receipt? Reply with just their name.", answer("Nuri")]),
  ...pair("extraction", "last-update", "development",
    ["The rota initially shows Amir on Saturday. On Tuesday the coordinator replaced Amir with Jo for Saturday. A later update assigns Sal to Monday only. Who is on Saturday now? Reply with just their name.", answer("Jo")],
    ["The sheet first listed box X in room 4 and Y in room 5. X was moved to room 7, and later Y moved to room 2. Which room now stores X? Reply with the number only.", numeric(7)]),
  ...pair("extraction", "line-selection", "development",
    ["Here are record pairs of ID and pending units: N7 3, D2 0, B4 6, J1 0. List exactly the IDs with zero pending units as a raw JSON array of strings in input order.", json(["D2", "J1"])],
    ["Records show customer and paid units: Alba 2, Jules 1, Ivo 4, Sena 1. Return a raw JSON array of names with exactly one paid unit, in input order.", json(["Jules", "Sena"])]),
  ...pair("extraction", "numeric-extreme", "test",
    ["Museum display lengths in centimeters: Reed 17, Flint 11, Clay 13, Glass 20. Which display is shortest? Reply with its name only.", answer("Flint")],
    ["Published totals: River 4, Mesa 14, Coast 9. Which total is second highest? Reply with its name only.", answer("Coast")]),

  ...pair("classification", "membership", "train",
    ["Rules: label a beverage HOT if its temperature is at least 60 C, otherwise COLD. Measured temperature is 45 C. Return only the uppercase label.", answer("COLD")],
    ["Label a package HEAVY if mass is at least 12 kg, otherwise LIGHT. This package is exactly 12 kg. Return only the uppercase label.", answer("HEAVY")]),
  ...pair("classification", "intent", "train",
    ["Use only RETURN or SUPPORT. A request to send an item back is RETURN. A request for help operating an item is SUPPORT. Message: Could you tell me which button changes the mode? Reply with the label only.", answer("SUPPORT")],
    ["Use only CANCEL or RESCHEDULE. Cancel means remove the appointment. Reschedule means move it to a different time. Message: I still want to come. Can we make it Thursday instead? Reply with the label only.", answer("RESCHEDULE")]),
  ...pair("classification", "override", "development",
    ["First apply this override: any ticket marked fraud goes to SECURITY. Otherwise payment failures go to BILLING and other tickets to GENERAL. The ticket says payment failed and is marked fraud. Reply with the label only.", answer("SECURITY")],
    ["Default label is STANDARD. An order is LARGE if it contains more than 20 units. An order on hold must be labeled HOLD instead. This order contains 33 units and is on hold. Reply with the label only.", answer("HOLD")]),
  ...pair("classification", "evidence-status", "development",
    ["Choose SUPPORTED when the claim follows from the record, CONTRADICTED when the record proves it wrong, or UNKNOWN otherwise. Record: June and Ravi each own a bike. Claim: June owns a red bike. Reply with the label only.", answer("UNKNOWN")],
    ["Choose SUPPORTED when the claim follows from the record, CONTRADICTED when the record proves it wrong, or UNKNOWN otherwise. Record: only Maya and Soren attended. Claim: Cora attended. Reply with the label only.", answer("CONTRADICTED")]),
  ...pair("classification", "sentiment", "test",
    ["Classify this review as POSITIVE or NEGATIVE. Review: It arrived broken and the replacement broke the next day. Reply with the label only.", answer("NEGATIVE")],
    ["Classify this review as POSITIVE or NEGATIVE. Review: The staff were helpful and I would gladly come back. Reply with the label only.", answer("POSITIVE")]),

  ...pair("instruction", "stable-sort", "train",
    ["Sort these letters alphabetically, keep any duplicates, and concatenate without separators: d, a, c, a. Return only the result.", answer("aacd")],
    ["Sort digits 5, 9, 1, 5 numerically in descending order and concatenate without separators. Return only the result.", answer("9551")]),
  ...pair("instruction", "line-preservation", "train",
    ["Return two lines. The first line must be exactly dawn and the second exactly dusk. Add nothing else.", answer("dawn\ndusk")],
    ["Return exactly two lines: line one is North and line two is South. Preserve the capitalization and add nothing else.", answer("North\nSouth")]),
  ...pair("instruction", "token-replacement", "development",
    ["Replace every digit in the string p7m03 with X, leaving all letters untouched. Return only the new string.", answer("pXmXX")],
    ["Replace every uppercase N in NoNe with lowercase r, leaving all other characters untouched. Return only the new string.", answer("rore")]),
  ...pair("instruction", "exclusive-indices", "development",
    ["From the ordered words red maple blue fir gold elm, keep words in positions 1, 4, and 6, counting from one. Join them with hyphens and return only that line.", answer("red-fir-elm")],
    ["From the ordered letters C G T A P N R, remove positions 2 and 5, counting from one. Join the remaining letters without spaces. Reply with the result only.", answer("CTANR")]),
  ...pair("instruction", "fixed-prefix", "test",
    ["Return the word elk written in uppercase with id= as a lowercase prefix. Add no spaces or punctuation besides the equals sign.", answer("id=ELK")],
    ["Return the word fern in lowercase, preceded immediately by the uppercase prefix CODE and a colon. Add no spaces.", answer("CODE:fern")]),
];
