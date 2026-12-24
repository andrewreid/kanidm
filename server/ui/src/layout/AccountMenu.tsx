import { CircleUserRoundIcon, LogOutIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AuthenticatedSession } from "@/api/session";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface Props {
  session: AuthenticatedSession;
  isSigningOut: boolean;
  onSignOut: () => void;
}

export function AccountMenu({ session, isSigningOut, onSignOut }: Props) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={t("app.account", { name: session.display_name })}
          />
        }
      >
        <CircleUserRoundIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto max-w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="break-words">
            <span className="block text-sm text-foreground">{session.display_name}</span>
            {session.spn}
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={isSigningOut} onClick={onSignOut}>
          <LogOutIcon />
          {t("actions.signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
