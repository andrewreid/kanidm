import { Link } from "@tanstack/react-router";
import { HouseIcon, KeyRoundIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AuthenticatedSession } from "@/api/session";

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
    { to: "/", label: t("app.home"), icon: HouseIcon, visible: true },
    {
      to: "/credentials",
      label: t("credentials.title"),
      icon: KeyRoundIcon,
      visible: session.ui_hints.includes("credentialupdate"),
    },
  ] as const;

  return (
    <nav aria-label={t("app.navigation")}>
      <ul className="flex flex-col gap-1">
        {items
          .filter(({ visible }) => visible)
          .map(({ to, label, icon: Icon }) => (
            <li key={to}>
              <Link
                to={to}
                activeOptions={{ exact: to === "/" }}
                {...(onNavigate && { onClick: onNavigate })}
                className="flex items-center gap-2 rounded-md px-3 py-2 text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-accent-foreground"
              >
                <Icon className="size-4" aria-hidden />
                {label}
              </Link>
            </li>
          ))}
      </ul>
    </nav>
  );
}
