import { useTranslation } from "react-i18next";
import { Card } from "@/components/Card";
import { PublicLayout } from "./PublicLayout";

/** What the app is doing, instead of a page. */
export function StatusCard({ children }: { children: string }) {
  return (
    <Card className="w-full p-7 text-center text-muted-foreground">
      <output>{children}</output>
    </Card>
  );
}

/** This stays hidden at first, to avoid a flash of another page when the server answers quickly. */
export function Loading() {
  const { t } = useTranslation();
  return (
    <div className="animate-in fill-mode-backwards delay-300 duration-200 fade-in">
      <PublicLayout>
        <StatusCard>{t("app.loading")}</StatusCard>
      </PublicLayout>
    </div>
  );
}
