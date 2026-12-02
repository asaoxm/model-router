/**
 * Runs before first paint so the saved theme never flashes.
 * Kept as a plain string: it must not depend on the React runtime.
 */
const script = `(function(){
  try {
    var state = {};
    try { state = JSON.parse(localStorage.getItem("mr.theme") || "{}") || {}; } catch (e) {}
    var mode = state.mode || "system";
    var prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    var dark = mode === "dark" || (mode === "system" && prefersDark);
    var root = document.documentElement;
    root.classList.toggle("dark", dark);
    root.dataset.themeMode = mode;
    if (state.seed) root.dataset.seed = state.seed;
    var css = localStorage.getItem("mr.theme.css");
    if (css) {
      var el = document.createElement("style");
      el.id = "m3-theme";
      el.textContent = css;
      document.head.appendChild(el);
    }
  } catch (e) {}
})();`;

export function ThemeScript() {
  return <script dangerouslySetInnerHTML={{ __html: script }} />;
}
