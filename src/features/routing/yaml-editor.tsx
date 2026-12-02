"use client";

import { useEffect, useRef } from "react";

/**
 * CodeMirror is only pulled in when the Advanced panel opens, keeping it out of
 * the initial bundle for every other route.
 */
export function YamlEditor({
  value,
  onChange,
  invalid,
}: {
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<{ destroy: () => void } | null>(null);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const [{ EditorView, basicSetup }, { yaml }] = await Promise.all([
        import("codemirror"),
        import("@codemirror/lang-yaml"),
      ]);
      if (cancelled || !host.current) return;

      const editor = new EditorView({
        doc: value,
        extensions: [
          basicSetup,
          yaml(),
          EditorView.theme({
            "&": {
              backgroundColor: "var(--md-sys-color-surface-container-lowest)",
              color: "var(--md-sys-color-on-surface)",
              fontSize: "13px",
              borderRadius: "8px",
              border: invalid
                ? "1px solid var(--md-sys-color-error)"
                : "1px solid var(--md-sys-color-outline-variant)",
            },
            ".cm-gutters": {
              backgroundColor: "var(--md-sys-color-surface-container-low)",
              color: "var(--md-sys-color-on-surface-variant)",
              border: "none",
            },
            ".cm-content": { fontFamily: "var(--font-mono)" },
            "&.cm-focused": { outline: "2px solid var(--md-sys-color-primary)", outlineOffset: "2px" },
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
        ],
        parent: host.current,
      });
      view.current = editor;
    })();

    return () => {
      cancelled = true;
      view.current?.destroy();
      view.current = null;
    };
    // Recreate only when the panel mounts; document edits are handled by the listener.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <div ref={host} className="min-h-[320px] overflow-hidden rounded-lg" aria-label="Routing YAML editor" />;
}
