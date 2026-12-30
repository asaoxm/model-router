/**
 * Guesses what a task needs: an answer in a chat, or an agent that works in a project. The two cost
 * very different amounts, so a recommendation must not price one as the other. It is only a guess
 * from the text, for previews: the user can change it. Requests to the gateway are judged by their
 * tools instead (`agent-work.ts`). English only; anything unclear counts as chat.
 */
export type WorkKind = "chat" | "agent";

const CHANGE = /\b(?:fix(?:es|ing)?|add|implement|refactor|migrat\w+|upgrade|update|remove|delete|replace|convert|port|split|clean up|rename|set up|integrate|optimi[sz]e|speed up|debug|track (?:it|this|them)? ?down|profile|improve|support|extend|rewrite|restructure|deploy|investigate|get|make|find (?:out why|the (?:cause|bug|leak|problem|race|ones|slow)))\b/i;
/** Verbs that change something which already runs. `make`, `get` and `update` are too common in everyday requests. */
const REPAIR = /\b(?:fix(?:es|ing)?|add|implement|refactor|migrat\w+|upgrade|remove|replace|convert|port|split|clean up|set up|integrate|optimi[sz]e|debug|track (?:it|this|them)? ?down|profile|find (?:out why|the (?:cause|bug|leak|race|ones|slow)))\b/i;
const FILE = /(?:^|[\s`'"(])(?:[\w.-]+\/)*[\w-]+\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|swift|rb|php|cs|cpp|cc|c|h|hpp|scala|exs?|vue|svelte|css|scss|sql|ya?ml|toml|lua|dart|sh)\b/i;
const CODEBASE = /\b(?:repo(?:sitory)?|code ?base|monorepo|pull request|ci|ci\/cd|github actions|docker(?:file)?|endpoints?|front-?end|back-?end|middleware|(?:unit|regression|integration|e2e) tests?|test suite|lint(?:er)?|dependencies|migrations?|database|schema|(?:user|orders?|database|sql) tables?|(?:next|node|vue|react|express|nest)(?:\.?js)?|django|flask|fastapi|rails|spring|laravel|flutter|android|ios|kubernetes|redux|webpack|vite|orm|race condition|memory leak)\b/i;
const OWN_SOFTWARE = /\b(?:my|our|the|this|a|an)\s+(?:[\w.+#-]+\s+){0,3}(?:app|apps|application|website|web ?site|site|shop|project|service|server|api|dashboard|module|package|library|plugin|cli|component|database|tests?|build|pipeline|job|page|bot|game|code)\b/i;
const NEW_SOFTWARE = /\b(?:build|create|make|develop|write|code|program)\b(?:\s+(?:me|us))?\s+(?:an?|the|my|our)?\s*(?:[\w.+#-]+\s+){0,5}(?:app|application|web ?site|extension|command.line tool|cli(?: tool)?|game|bot|dashboard|web server|rest api|plugin|browser add-on|package|library)\b/i;
/** A bug report describes a fault in a project without asking for anything. */
const REPORT = /\b(?:steps to reproduce|to reproduce|reproduction|expected (?:behaviou?r|result|output)|actual (?:behaviou?r|result|output)|describe the bug|bug report|current behaviou?r|feature request|regression|stack ?trace|traceback|affected versions?|proposed (?:solution|change|fix))\b/i;
/** Names from code, such as `parse_date` or `B.[id]`. Two of them in a longer text point to an issue in a project. */
const IDENTIFIER = /`[^`\n]*[\w)][^`\n]*`|\b[a-z]+_[a-z_]+\b|\b[a-z]+[A-Z]\w+\b/g;
const WANTS_IDEAS = /\b(?:ideas?|design document|slogan|blog post|essay|story|article|advice|tips|summary|act as|outline)\b|\b(?:tell|teach|show) me how\b|\bi (?:want|would like|am trying) to (?:write|create|make|build|start)\b[^.?!]{0,80}[.?!]?\s*(?:what|how|can|could|please (?:tell|explain))\b/i;
const ASKS_TO_EXPLAIN = /^\s*(?:(?:can|could|would) you (?:please )?|please )?(?:explain|describe|compare|summari[sz]e|what|which|who|when|where|how (?:do|does|can|to|many|much|is|are)|why (?:do|does|is|are)|is|are|should|suggest|recommend|give (?:me )?(?:feedback|some|an? (?:example|list|overview))|list|translate|proofread)\b/i;

export function guessWork(prompt: string): WorkKind {
  const text = prompt.slice(0, 30_000);
  const prose = text.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/https?:\/\/\S+/g, " ");
  const pasted = prose.length < text.length && text.includes("```");
  if (REPORT.test(prose) && (pasted || FILE.test(prose) || CODEBASE.test(prose) || prose.length > 400)) return "agent";
  if (ASKS_TO_EXPLAIN.test(prose)) return "chat";
  if (WANTS_IDEAS.test(prose) && !FILE.test(prose)) return "chat";
  if (NEW_SOFTWARE.test(prose)) return "agent";
  if (FILE.test(prose) && CHANGE.test(prose)) return "agent";
  // Code pasted into a short message can be answered in the chat.
  if (pasted && prose.trim().length < 400) return "chat";
  if (CODEBASE.test(prose) && (CHANGE.test(prose) || prose.length > 400)) return "agent";
  if (prose.length > 250 && (prose.match(IDENTIFIER)?.length ?? 0) >= 2) return "agent";
  return OWN_SOFTWARE.test(prose) && REPAIR.test(prose) ? "agent" : "chat";
}
