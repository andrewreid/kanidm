import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import type { Opened } from "@/api/credentials";
import { CredentialEditor, type EditorState } from "./CredentialEditor";

/**
 * An editor that ends when the user leaves the page. `open` can't change. The browser can keep the
 * page as it was, and calls `onReturn` when it shows it again.
 */
export function useCredentialEditor(
  open: () => Promise<Opened>,
  onReturn: (editor: CredentialEditor) => void,
): {
  editor: CredentialEditor;
  state: EditorState;
} {
  const [editor] = useState(() => new CredentialEditor(open));
  const state = useSyncExternalStore(editor.subscribe, editor.getState);

  const returned = useEffectEvent(() => onReturn(editor));
  useEffect(() => {
    const hide = () => editor.stop();
    const show = ({ persisted }: PageTransitionEvent) => {
      if (persisted) {
        returned();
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
