import { canonicalJson } from "../../server/core/rng";

export const PILOT_SUITE_ID = "routerlm-pilot-authored-v1";

export const PILOT_CATEGORIES = ["math", "reasoning", "formatting", "extraction", "classification", "instruction"] as const;
export type PilotCategory = typeof PILOT_CATEGORIES[number];
type Split = "train" | "development" | "test";
type Difficulty = "easy" | "medium" | "hard";
type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };
type Scorer =
  | { kind: "exact"; expected: string }
  | { kind: "numeric"; expected: number }
  | { kind: "json"; expected: JsonValue }
  | { kind: "contains"; required: readonly string[]; forbidden: string; maxWords: number };

export interface PilotTask {
  readonly id: string;
  readonly family: string;
  readonly category: PilotCategory;
  readonly split: Split;
  readonly difficulty: Difficulty;
  readonly outputFormat: "plain" | "json" | "number";
  readonly prompt: string;
  readonly scorer: Scorer;
}

const exact = (expected: string): Scorer => ({ kind: "exact", expected });
const number = (expected: number): Scorer => ({ kind: "numeric", expected });
const json = (expected: JsonValue): Scorer => ({ kind: "json", expected });

type TaskDraft = readonly [prompt: string, scorer: Scorer, difficulty: Difficulty];

function family(category: PilotCategory, name: string, split: Split, tasks: readonly [TaskDraft, TaskDraft]): PilotTask[] {
  const family = `${category}/${name}`;
  return tasks.map(([prompt, scorer, difficulty], index) => ({
    id: `${family}/${index + 1}`,
    family,
    category,
    split,
    difficulty,
    outputFormat: scorer.kind === "json" ? "json" : scorer.kind === "numeric" ? "number" : "plain",
    prompt,
    scorer,
  }));
}

/** Original, authored probes for the local experiment. Related prompts always share a split. */
export const pilotTasks: readonly PilotTask[] = [
  ...family("math", "remainders", "train", [
    ["A crate holds 16 mugs. Fill as many whole crates as possible from 391 mugs. How many mugs are left? Reply with the number only.", number(7), "easy"],
    ["A fair packs 314 leaflets into complete bundles of 23. It puts the leftover leaflets into envelopes of 3. How many leaflets are left after both packing steps? Reply with the number only.", number(0), "medium"],
  ]),
  ...family("math", "discount-order", "train", [
    ["A 120-credit pass first loses 25 percent of its price, then gains a fixed 6-credit fee. What is the final price in credits? Reply with the number only.", number(96), "easy"],
    ["A 240-credit repair bill gets a 15 percent discount, adds a fixed 16-credit fee, and then gets a 10 percent rebate on the new total. What is finally paid in credits? Reply with the number only.", number(198), "medium"],
  ]),
  ...family("math", "paced-production", "train", [
    ["A stamp machine makes 9 labels in 4 minutes at a constant rate. Excluding a 3-minute pause, it runs for 20 minutes. How many labels does it make? Reply with the number only.", number(45), "easy"],
    ["Blue makes 7 pieces per minute and Green makes 5. They both start together. Blue stops after 4 minutes, and Green stops after 9 minutes total. Seven pieces are rejected. How many remain? Reply with the number only.", number(66), "medium"],
  ]),
  ...family("math", "weighted-reconstruction", "development", [
    ["A set has 12 readings with an average of 18. Eight are removed, and their average was 16. What is the average of the four readings that remain? Reply with the number only.", number(22), "medium"],
    ["A box has 8 tiles averaging 13 grams, and a bag has 5 tiles averaging 8 grams. One 14-gram tile is removed from the box, and all remaining tiles are mixed. What is their average in grams? Round to two decimal places. Reply with the number only.", number(10.83), "hard"],
  ]),
  ...family("math", "counting-restrictions", "test", [
    ["Make three-digit numbers using 1, 2, 3, 4 without repetition. Count the numbers that are greater than 230 and end in an odd digit. Reply with the number only.", number(9), "hard"],
    ["Four friends Ina, Jo, Kai, and Lux sit in a row of four seats. Ina must sit immediately to the left of Jo. Lux must be somewhere to the left of Kai. How many orders are possible? Reply with the number only.", number(3), "hard"],
  ]),
  ...family("reasoning", "appointment-order", "train", [
    ["Aya is before Bee. Dee is after Cam. Bee is before Cam. What is the order? Reply with the four names separated by commas and no spaces.", exact("Aya,Bee,Cam,Dee"), "easy"],
    ["The only four stops are Elm, Oak, Ash, Yew. Elm is immediately after Oak. Yew is before Oak. Ash is not before Elm. Reply with the stops in order, separated by commas with no spaces.", exact("Yew,Oak,Elm,Ash"), "medium"],
  ]),
  ...family("reasoning", "conditional-groups", "train", [
    ["All pims are nals. No nals are veks. Can a pim be a vek under these rules? Reply exactly YES or NO.", exact("NO"), "easy"],
    ["All feps are nus. Some nus are reds, and no reds are jots. Does it follow that no fep is a jot? Reply exactly YES or NO.", exact("NO"), "medium"],
  ]),
  ...family("reasoning", "queued-edits", "train", [
    ["A queue is [mint, lime, plum], front first. Remove the front, add pear to the back, then move the new front to the back. What is at the front? Reply with the word only.", exact("plum"), "easy"],
    ["A queue is [oak, ash, elm, pine], front first. Move the front to the back twice, remove the new back, then insert yew at the front. Reply with the final queue, front first, using commas and no spaces.", exact("yew,elm,pine,oak"), "medium"],
  ]),
  ...family("reasoning", "label-permutation", "development", [
    ["Three envelopes hold exactly one card each: blue, gold, red. The blue card is not in envelope A or C. Envelope C does not hold gold. Which envelope holds gold? Reply with the single capital letter.", exact("A"), "medium"],
    ["Pia, Quinn, Rui, and Sia each picked a different fruit from apple, pear, plum, kiwi. Rui picked pear. Pia picked neither apple nor plum. Quinn picked neither apple nor kiwi. Who picked apple? Reply with the name only.", exact("Sia"), "medium"],
  ]),
  ...family("reasoning", "truth-card", "test", [
    ["There is one blue coin in one of boxes A, B, C. A's label says 'The coin is here'. B's label says 'The coin is not here'. C's label says 'The coin is not in A'. Exactly one label is true. Which box holds the coin? Reply with the single capital letter.", exact("B"), "hard"],
    ["One of Lee, Mo, or Noa moved a book. Lee says 'Mo moved it'. Mo says 'I did not move it'. Noa says 'I moved it'. Exactly two statements are true. Who moved it? Reply with the name only.", exact("Noa"), "hard"],
  ]),
  ...family("formatting", "json-shape", "train", [
    ["Output a raw JSON object only, with exactly keys town and visits. Town is the string Neri. Visits is an array containing the numbers 3 and 8 in that order.", json({ town: "Neri", visits: [3, 8] }), "easy"],
    ["Output a raw JSON object only, with exactly keys tag and state. The value of tag is the string 08. State is another object with exactly keys ready (boolean false) and code (null).", json({ tag: "08", state: { ready: false, code: null } }), "medium"],
  ]),
  ...family("formatting", "word-order", "train", [
    ["Sort wedge, ink, an, oval by length from shortest to longest. Reply as one line, joined with vertical bars and no spaces.", exact("an|ink|oval|wedge"), "easy"],
    ["Sort cobalt, cedar, coral, coal, cob by length increasing. Break ties by reverse alphabetical order. Reply as comma-separated words with no spaces.", exact("cob,coal,coral,cedar,cobalt"), "medium"],
  ]),
  ...family("formatting", "json-escapes", "train", [
    ['Output only a raw JSON object with exactly one key, label. Its string value is Mira said "go" (including those quote characters).', json({ label: 'Mira said "go"' }), "medium"],
    ["Output only a raw JSON array with two strings. First is north and south separated by one newline character. Second is a and b separated by one backslash character.", json(["north\nsouth", "a\\b"]), "hard"],
  ]),
  ...family("formatting", "decimal-padding", "development", [
    ["Format 8.4 as a decimal with exactly two digits before the dot and three digits after it, padding with zeros as needed. Reply with only the result.", exact("08.400"), "easy"],
    ["Format positive 3.4 and negative 0.2 in that order. Include each sign explicitly, pad to two whole digits and two decimal digits, and join the two results with a slash with no spaces. Reply with only the result.", exact("+03.40/-00.20"), "medium"],
  ]),
  ...family("formatting", "csv-escaping", "test", [
    ["Produce one CSV line with two fields exactly, no header or code fence. Field 1 is the text Linen, folded. Field 2 is 12. Quote only fields that need CSV quoting.", exact('"Linen, folded",12'), "medium"],
    ['Produce one CSV line with two fields, no header or code fence. Field 1 is the exact text The "north" hall. Field 2 is empty. Quote only fields that need CSV quoting.', exact('"The ""north"" hall",'), "hard"],
  ]),
  ...family("extraction", "owner-updates", "train", [
    ["Log: item N4 started with owner Lana; item K8 started with owner Min; item N4 was reassigned to Vera. Give the current owner of N4. Reply with the name only.", exact("Vera"), "easy"],
    ["Item N5 first belonged to Cato, then switched to Dana. Item S2 was reassigned to Lin. Dana took ownership of S2 after Lin, while Pia was assigned N5 as reviewer only. What are the owners of N5 and S2, in that order? Use commas and no spaces.", exact("Dana,Dana"), "medium"],
  ]),
  ...family("extraction", "inventory-flags", "train", [
    ["Rows: AA available, BE reserved, CX available, DF lost. Return the available IDs as a raw JSON array of strings in the order listed. Output only JSON.", json(["AA", "CX"]), "easy"],
    ["Rows are code, status, quantity: TM held 10; FN open 5; AV open 4; BT open 8; QD held 8. Return the open codes with quantity at least 5 as a raw JSON array of strings sorted alphabetically. Output only JSON.", json(["BT", "FN"]), "medium"],
  ]),
  ...family("extraction", "time-slot", "train", [
    ["Open slots are 10:10, 10:25, 10:55. Choose the earliest slot strictly after 10:25. Return only HH:MM.", exact("10:55"), "easy"],
    ["Pickup slots: 14:10 red, 14:25 blue, 14:40 red, 15:20 red. Choose the latest red slot at least 15 minutes before 15:00. Return only HH:MM.", exact("14:40"), "medium"],
  ]),
  ...family("extraction", "filter-and-encode", "development", [
    ["Records with id and active flag: 4 false, 2 true, 7 true, 3 false. Return a raw JSON object with the single key ids, whose value is active ids as numbers in decreasing order.", json({ ids: [7, 2] }), "medium"],
    ["Grids, with counts first: 4 north red; 6 north blue; 2 south red; 1 north red; 9 west red. For only red rows, return a raw JSON object mapping place to its total. Exclude any place without red rows.", json({ north: 5, south: 2, west: 9 }), "hard"],
  ]),
  ...family("extraction", "revision-totals", "test", [
    ["Order amounts as entered: X5 12, A7 80, X5 51, T2 60, A7 30. Repeated IDs replace their earlier amounts. Report the final total of all orders. Reply with the number only.", number(141), "medium"],
    ["Store figures: row 1 P 16; row 2 Q 29; row 3 P 40 replaces row 1; row 4 S 14; row 5 Q canceled; row 6 S 11 replaces row 4; row 7 Q 18 restores Q at 18. Report the final total. Reply with the number only.", number(69), "hard"],
  ]),
  ...family("classification", "precedence", "train", [
    ["Label a parcel ARCHIVE if canceled; otherwise FAST if urgent; otherwise REGULAR. This parcel is urgent and canceled. Reply with the label only.", exact("ARCHIVE"), "easy"],
    ["Loan rules in order: use HOLD when a request has a prior penalty, else RENEW if it is a return visit, else NEW. A return visitor has no prior penalty. Reply with the label only.", exact("RENEW"), "easy"],
  ]),
  ...family("classification", "bounds", "train", [
    ["Labels for whole-number counts: LOW is below 12, HIGH is at least 25, and OK is everything else. The count is 12. Reply with the label only.", exact("OK"), "easy"],
    ["If the depth is 15 or more, label DEEP. If it is below 8, label SHALLOW. Otherwise label MID. For depths 8, 14, 15, 7, output the labels in order, with commas and no spaces.", exact("MID,MID,DEEP,SHALLOW"), "medium"],
  ]),
  ...family("classification", "text-intent", "train", [
    ["Classify the user's immediate requested action as CHECK, CANCEL, or CHANGE: 'Please keep the reservation, but move it to Friday'. Reply with the label only.", exact("CHANGE"), "easy"],
    ["Use DELETE for a removal request, STATE for a request for existing information, and ADD for a request to create. Text: 'I considered removing the blue item, but for now just tell me whether it exists.' Reply with the label only.", exact("STATE"), "medium"],
  ]),
  ...family("classification", "aggregate-flags", "development", [
    ["Given red and blue counts, choose RED when red exceeds blue by 2 or more, BLUE when blue exceeds red by 2 or more, and MIX otherwise. Counts are red 8 and blue 9. Reply with the label only.", exact("MIX"), "easy"],
    ["Labels: PASS if all four readings are at least 7; REVIEW if exactly one is below 7; HOLD if two or more are below 7. Readings are 7, 8, 6, 7. Reply with the label only.", exact("REVIEW"), "medium"],
  ]),
  ...family("classification", "override-and-exception", "test", [
    ["Classify as HOLD if the flag is off. Otherwise classify as READY if age is 5 or more, except use OLD for ages 12 or more. Anything else is NEW. Classify the four rows in order: on 4; off 15; on 12; on 11. Use commas with no spaces.", exact("NEW,HOLD,OLD,READY"), "hard"],
    ["When frozen, a box is COLD unless it is open, in which case it is ALERT. Non-frozen boxes are NORMAL unless they are broken, in which case they are ALERT. Report labels for (frozen, closed, broken), (frozen, open, intact), (not frozen, open, intact), with commas and no spaces.", exact("COLD,ALERT,NORMAL"), "hard"],
  ]),
  ...family("instruction", "constrained-phrase", "train", [
    ["Write a short sign of no more than 12 words that contains the exact lowercase phrases 'quiet room' and 'doors close', and does not use the word please.", { kind: "contains", required: ["quiet room", "doors close"], forbidden: "please", maxWords: 12 }, "easy"],
    ["Write a short note of no more than 10 words using the exact lowercase phrases 'paper tickets' and 'side entrance'. Do not use the word main.", { kind: "contains", required: ["paper tickets", "side entrance"], forbidden: "main", maxWords: 10 }, "medium"],
  ]),
  ...family("instruction", "code-token", "train", [
    ["For this greeting test, reply exactly with hallo#72 including the hash and no explanation.", exact("hallo#72"), "easy"],
    ["Start with the string ok. Append the literal text ? then repeat the same resulting string one more time without a space. Reply only with the result.", exact("ok?ok?"), "medium"],
  ]),
  ...family("instruction", "select-words", "train", [
    ["From 'fig mint blue iris', return the second and fourth words in that order, with one space between and nothing else.", exact("mint iris"), "easy"],
    ["Use words from 'reed moon kite lake flax'. Keep only words with an even position, counting from one. Reverse the order of the chosen words and join with a plus sign. Return only the result.", exact("lake+moon"), "medium"],
  ]),
  ...family("instruction", "case-and-reversal", "development", [
    ["Reverse the characters of crane, then make the last character uppercase. Reply with only the result.", exact("enarC"), "medium"],
    ["Take the first three letters of the word garden, reverse those three letters, uppercase the first two letters of that result, then append 8. Return only the result.", exact("RAg8"), "medium"],
  ]),
  ...family("instruction", "multi-rule-substitution", "test", [
    ["Start with AA-BB-CC. Replace BB with D, remove the first hyphen, then append the last character twice. Keep the remaining hyphen. Return only the resulting string.", exact("AAD-CCCC"), "hard"],
    ["Treat az, bx, cy as three groups. Move the first group to the end, uppercase only the letters of the middle group in the resulting order, then concatenate the groups without punctuation. Reply with only the result.", exact("bxCYaz"), "hard"],
  ]),
];

const DECIMAL_ONLY = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/u;

function hasPhrase(text: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, "u").test(text);
}

export function scorePilotAnswer(task: PilotTask, answer: string): 0 | 1 {
  const actual = answer.trim();
  if (!actual) return 0;
  const { scorer } = task;
  switch (scorer.kind) {
    case "exact":
      return actual.replaceAll("\r\n", "\n") === scorer.expected ? 1 : 0;
    case "numeric":
      return DECIMAL_ONLY.test(actual) && Number(actual) === scorer.expected ? 1 : 0;
    case "json":
      try {
        const parsed: unknown = JSON.parse(actual, (_key, value: unknown) => {
          if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Non-finite JSON number.");
          return value;
        });
        return canonicalJson(parsed) === canonicalJson(scorer.expected) ? 1 : 0;
      } catch {
        return 0;
      }
    case "contains":
      return (actual.match(/[\p{L}\p{N}]+/gu) ?? []).length <= scorer.maxWords &&
        scorer.required.every((phrase) => hasPhrase(actual, phrase)) &&
        !hasPhrase(actual.toLowerCase(), scorer.forbidden) ? 1 : 0;
  }
}
