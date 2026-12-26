import { useEffect, useState, useSyncExternalStore } from "react";
import type { Opened } from "@/api/credentials";
import { CredentialEditor, type EditorState } from "./CredentialEditor";

/** An editor that ends when the user leaves the page. `open` can't change. */
export function useCredentialEditor(open: () => Promise<Opened>): {
  editor: CredentialEditor;
  state: EditorState;
} {
  const [editor] = useState(() => new CredentialEditor(open));
  const state = useSyncExternalStore(editor.subscribe, editor.getState);

  useEffect(() => {
    let wasOpen = false;
    const hide = () => {
      const { name } = editor.getState();
      wasOpen = name === "opening" || name === "open";
      if (wasOpen) {
        editor.stop();
      }
    };
    // The browser can keep the page as it was, and show it again later.
    const show = ({ persisted }: PageTransitionEvent) => {
      if (persisted && wasOpen) {
        void editor.start();
      }
    };
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      editor.stop();
    };
  }, [editor]);

  return { editor, state };
}
