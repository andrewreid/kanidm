import { Link } from "@tanstack/react-router";
import { KeyIcon, LayoutGridIcon, UserIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AuthenticatedSession } from "@/api/session";
import { navItem } from "./navItem";

interface Props {
  session: AuthenticatedSession;
  onNavigate?: () => void;
}

/**
 * Links to the pages that the session supports. This only avoids offering pages that are of no use
 * to the account. The server decides what the account can read and change.
 */
export function Navigation({ session, onNavigate }: Props) {
  const { t } = useTranslation();
  const items = [
    { to: "/", label: t("applications.title"), icon: LayoutGridIcon, visible: true },
    { to: "/profile", label: t("profile.title"), icon: UserIcon, visible: true },
    {
      to: "/credentials",
      label: t("credentials.title"),
      icon: KeyIcon,
      visible: session.ui_hints.includes("credentialupdate"),
    },
  ] as const;

  return (
    <nav aria-label={t("app.navigation")}>
      <ul className="flex flex-col gap-0.5">
        {items
          .filter(({ visible }) => visible)
          .map(({ to, label, icon: Icon }) => (
            <li key={to}>
              <Link
                to={to}
                activeOptions={{ exact: to === "/" }}
                {...(onNavigate && { onClick: onNavigate })}
                className={navItem}
              >
                <Icon className="size-4.5" strokeWidth={1.8} aria-hidden />
                {label}
              </Link>
            </li>
          ))}
      </ul>
    </nav>
  );
}
