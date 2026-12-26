import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Entry } from "@/api/entry";
import { Badge } from "@/components/Badge";
import { formatDay } from "@/entry/dates";
import { validityOf } from "@/entry/describe";

/** Whether a person can sign in now, if the user can see that. */
export function ValidityBadge({ person }: { person: Entry }) {
  const { t } = useTranslation();
  const [now] = useState(() => Date.now());
  const validity = validityOf(person, now);
  switch (validity?.name) {
    case "active":
      return <Badge tone="success">{t("people.active")}</Badge>;
    case "expired":
      return <Badge tone="destructive">{t("people.expired")}</Badge>;
    case "starts":
      return <Badge>{t("people.starts", { date: formatDay(validity.date) })}</Badge>;
    case "ends":
      return <Badge>{t("people.ends", { date: formatDay(validity.date) })}</Badge>;
    case undefined:
      return null;
  }
}
