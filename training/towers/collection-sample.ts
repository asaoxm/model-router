import type { PilotTask } from "./pilot-tasks";

export const COLLECTION_SAMPLE_PROVENANCE = {
  id: "routerlm-collection-smoke-v1",
  version: 1,
  attribution: "ModelRouter collection smoke fixtures, authored for this project",
  license: "NOASSERTION",
  use: "diagnostic",
} as const;

type Scorer = Exclude<PilotTask["scorer"], { kind: "contains" }>;
type Draft = readonly [name: string, difficulty: PilotTask["difficulty"], prompt: string, scorer: Scorer];

const exact = (expected: string): Scorer => ({ kind: "exact", expected });
const numeric = (expected: number): Scorer => ({ kind: "numeric", expected });
const json = (expected: Extract<Scorer, { kind: "json" }>["expected"]): Scorer => ({ kind: "json", expected });

function tasks(category: PilotTask["category"], drafts: readonly Draft[]): PilotTask[] {
  return drafts.map(([name, difficulty, prompt, scorer]) => {
    const id = `collection-smoke/v1/${category}/${name}`;
    return {
      id, family: id, category, split: "development", difficulty, prompt, scorer,
      outputFormat: scorer.kind === "numeric" ? "number" : scorer.kind === "json" ? "json" : "plain",
    };
  });
}

export const collectionSample: readonly PilotTask[] = [
  ...tasks("math", [
    ["fabric-units", "easy", "Three worktables each need 1.8 metres of fabric. Add 0.45 metres for setup and 0.35 metres for a spare. Fabric is sold in half-metre units. How many whole units must be bought? Reply with the number only.", numeric(13)],
    ["beacon-coincidences", "medium", "A lamp flashes every 6 minutes and a bell rings every 14 minutes. Both operate at 09:00, then continue without interruption. Ignore 09:00. How many minutes after 09:00 is the second time they operate together? Reply with the number only.", numeric(84)],
    ["floor-cycles", "easy", "A lift starts on floor -3. Its test cycle moves up 5 floors then down 2 floors. After seven full cycles, it descends four more floors. Which floor does it finish on? Reply with the integer only.", numeric(14)],
    ["ticket-suppliers", "medium", "Buy at least 11 tickets from one supplier. Red sells bundles of 6 for 23 credits and singles for 5 credits. Blue sells only bundles of 4 for 15 credits. Extra tickets may be discarded. What is the minimum number of credits required? Reply with the number only.", numeric(45)],
  ]),
  ...tasks("extraction", [
    ["returned-slip", "medium", "Packing slips in scan order, with status: KT7 sealed; JB2 returned; LB9 sealed; JB2 corrected to sealed; MP4 returned; XH6 returned. Give the slip IDs whose final status is returned, ordered by first appearance. Reply with comma-separated IDs and no spaces.", exact("MP4,XH6")],
    ["spectral-mark", "easy", "Archive note: the amber specimen was labeled CR-04 on the outer label and AB-73 on the inner label. The teal specimen was labeled CR-09 outside and AB-61 inside. Give the inner label of the amber specimen. Reply with only the label.", exact("AB-73")],
    ["room-appointments", "medium", "Appointments: 13:40 Iris field review; 14:00 Lark budget review; 14:20 Iris budget review; 14:40 Iris field review. The Iris appointment at 14:20 moved to Lark. Give the room of the final field review in chronological order. Reply with only the room name.", exact("Iris")],
    ["revision-medium", "easy", "Version table, with version, medium, status: 2 silk draft; 4 brass retired; 3 wax approved; 5 paper draft; 6 linen approved; 7 glass draft. Which medium has the largest approved version? Reply with only the medium.", exact("linen")],
  ]),
  ...tasks("classification", [
    ["pump-triage", "medium", "Classify by the first matching rule. If pressure exceeds 8, choose STOP. Otherwise, if a seal leaks, choose INSPECT. Otherwise choose RUN. Pressure is exactly 8 and the seal leaks. Reply with only the category in capitals.", exact("INSPECT")],
    ["gallery-donation", "easy", "Use these archive tags: OBJECT for a thing that exists physically, RECORD for a file, SERVICE for a promise of labor. A donor offers two hours to arrange exhibits and offers no item or recording. Reply with only the capitalized tag.", exact("SERVICE")],
    ["entry-group", "medium", "Registration codes use PUBLIC when every attendee may enter, STAFF when staff may enter and contractors may not, and PARTNER when both staff and contractors may enter but the public may not. The public door is locked. Staff and contractors may use the side door. Reply with the code only.", exact("PARTNER")],
    ["track-motion", "easy", "A sensor classifies an interval as REST if all sampled positions are equal, FORWARD if positions never decrease and at least one increases, and MIXED otherwise. Samples are 6, 6, 8, 10, 10. Reply with the category only.", exact("FORWARD")],
  ]),
  ...tasks("formatting", [
    ["ledger-variance", "medium", "The plan is 14 crates and the shipment is 11 crates. Return raw JSON with exactly the keys difference (shipment minus plan, as a number) and short (whether shipment is below plan, as a boolean). Output only the JSON object.", json({ difference: -3, short: true })],
    ["pair-names", "medium", "A record has name moss with weight 2, followed by name fern with weight 0. Return only a raw JSON array of [name, weight] pairs in arrival order. Preserve zero and use numbers for weights.", json([["moss", 2], ["fern", 0]])],
    ["state-normalization", "easy", "The patch marks sensor west as enabled and supplies no reading. Output only a raw JSON object with exactly one key west. Its value is an object with exactly two keys, enabled as a boolean and reading as null.", json({ west: { enabled: true, reading: null } })],
    ["mailbox-counts", "medium", "Mailboxes received tags blue, red, blue, green, red, blue. Return only a raw JSON object with one key per observed tag and its numeric count. Treat the tags as case-sensitive.", json({ blue: 3, red: 2, green: 1 })],
  ]),
  ...tasks("instruction", [
    ["js-nullish-sum", "medium", "Read the JavaScript without running it. What decimal integer is printed by `const x = 0 ?? 9; const y = null ?? 4; console.log(x + y);`? Reply with the integer only.", numeric(4)],
    ["python-slice", "medium", "Consider this Python code as text: `s = 'lantern'; print(s[1:6:2])`. What line would it print? Return only the characters printed, without quotes.", exact("atr")],
    ["js-reference", "medium", "Read this JavaScript without executing it: `const a = [2, 8]; const b = a; b.push(5); console.log(a.length - b[0]);` What decimal integer is printed? Reply with the integer only.", numeric(1)],
    ["pseudocode-accumulator", "hard", "Predict the printed value by reading the pseudocode. Initialize total = 2. For each k in [3, 4, 6], double total if k is even, otherwise subtract k from total. Print total. Reply with the integer only.", numeric(-4)],
  ]),
  ...tasks("reasoning", [
    ["signal-lights", "medium", "Exactly one of the red, green and white lights is on. If white is on, red is on. The maintenance report says red is off. Which light is on? Reply with the color in lowercase only.", exact("green")],
    ["ferry-transfer", "hard", "Choose one route from Wharf to Depot. Wharf to Ridge costs 4 and Ridge to Depot costs 5. Wharf to Pier costs 5 and Pier to Depot costs 4. Wharf to Glen costs 3 and Glen to Depot costs 7. Choose lowest total cost. Break ties by the alphabetically earlier intermediate stop. Reply with that stop's name only.", exact("Pier")],
    ["workshop-teams", "medium", "A workshop has two pairs among Arin, Bo, Ciel, and Dev. Arin cannot pair with Bo or Dev. Who is Bo paired with? Reply with the name only.", exact("Dev")],
    ["buffer-latch", "medium", "A latch starts closed. The operations are OPEN, FLIP, OPEN, FLIP, FLIP. OPEN always sets it open, and FLIP changes it to the opposite state. What is its final state? Reply exactly OPEN or CLOSED.", exact("OPEN")],
  ]),
];
