import { MenuIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AuthenticatedSession } from "@/api/session";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { AccountMenu } from "./AccountMenu";
import { Layout } from "./Layout";
import { Navigation } from "./Navigation";
import { SiteName } from "./SiteName";
import { ThemeMenu } from "./ThemeMenu";

interface Props {
  session: AuthenticatedSession;
  isSigningOut: boolean;
  onSignOut: () => void;
  children: ReactNode;
}

/** For pages that need a session. */
export function AppLayout({ children, ...account }: Props) {
  return (
    <Layout
      brand={
        <>
          <NavigationSheet session={account.session} />
          <SiteName />
        </>
      }
      tools={
        <>
          <ThemeMenu />
          <AccountMenu {...account} />
        </>
      }
      sidebar={<Navigation session={account.session} />}
    >
      {children}
    </Layout>
  );
}

/** The navigation on narrow screens. */
function NavigationSheet({ session }: { session: AuthenticatedSession }) {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  // The new page takes the focus after following a link. Otherwise it returns to the button.
  const hasNavigated = useRef(false);

  return (
    <Sheet
      open={isOpen}
      onOpenChange={(open) => {
        hasNavigated.current = false;
        setIsOpen(open);
      }}
    >
      <SheetTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            aria-label={t("app.openNavigation")}
          />
        }
      >
        <MenuIcon />
      </SheetTrigger>
      <SheetContent side="left" finalFocus={() => !hasNavigated.current}>
        <SheetHeader>
          <SheetTitle>{t("app.navigation")}</SheetTitle>
        </SheetHeader>
        <div className="px-2">
          <Navigation
            session={session}
            onNavigate={() => {
              hasNavigated.current = true;
              setIsOpen(false);
            }}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
