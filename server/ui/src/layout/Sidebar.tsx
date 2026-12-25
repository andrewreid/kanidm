import { Button } from "@base-ui/react/button";
import { LogOutIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AuthenticatedSession } from "@/api/session";
import { Navigation } from "./Navigation";
import { SmallLogo, useSite } from "./SiteLogo";
import { ThemeControl } from "./ThemeControl";
import { navItem } from "./navItem";

export interface SidebarProps {
  session: AuthenticatedSession;
  isSigningOut: boolean;
  onSignOut: () => void;
  onNavigate?: () => void;
  /** Shown beside the name of the site. */
  closeButton?: ReactNode;
}

/** The content of the sidebar, and of the menu that replaces it on narrow screens. */
export function Sidebar({
  session,
  isSigningOut,
  onSignOut,
  onNavigate,
  closeButton,
}: SidebarProps) {
  const { t } = useTranslation();
  const { name } = useSite();
  return (
    <div className="flex h-full flex-col gap-1 overflow-y-auto bg-sidebar [--ring:var(--sidebar-ring)] px-3 py-3.5 text-sidebar-foreground">
      <div className="flex items-center gap-2.5 px-1 pb-3">
        <SmallLogo />
        <span className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere">{name}</span>
        {closeButton}
      </div>
      <Navigation session={session} {...(onNavigate && { onNavigate })} />
      <div className="mt-auto flex flex-col gap-0.5 pt-4">
        <ThemeControl />
        <Button
          className={navItem}
          // Keep the focus here if signing out fails.
          focusableWhenDisabled
          disabled={isSigningOut}
          onClick={onSignOut}
        >
          <LogOutIcon className="size-4.5" strokeWidth={1.8} aria-hidden />
          {t("actions.signOut")}
        </Button>
        <p className="px-3 pt-2 text-sm wrap-anywhere text-sidebar-muted">{session.spn}</p>
      </div>
    </div>
  );
}
