import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { Opened } from "@/api/credentials";
import { CredentialEditor, type EditorState } from "./CredentialEditor";

/**
 * An editor that ends when the user leaves the page. `open` can't change. The browser can keep the
 * page as it was: `onHide` forgets what somebody else must not see there, and `onReturn` continues.
 */
export function useCredentialEditor(
  open: () => Promise<Opened>,
  { onHide, onReturn }: { onHide?: () => void; onReturn?: (editor: CredentialEditor) => void },
): {
  editor: CredentialEditor;
  state: EditorState;
} {
  const [editor] = useState(() => new CredentialEditor(open));
  const state = useSyncExternalStore(editor.subscribe, editor.getState);

  const returned = useEffectEvent(() => onReturn?.(editor));
  const hidden = useEffectEvent(() => onHide?.());
  useEffect(() => {
    const hide = () => {
      // The browser may keep the page as it is right after this.
      flushSync(() => {
        editor.stop();
        hidden();
      });
    };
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
