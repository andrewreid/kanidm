import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { PageHeader } from "@/administration/PageHeader";
import { Badge } from "@/components/Badge";
import { buttonVariants } from "@/components/ui/button";
import { FieldCard } from "@/customFields/FieldCard";
import { titleOf } from "@/customFields/describe";
import { customFieldsQuery } from "@/entry/queries";
import { Message } from "@/layout/Message";
import { LoadError, LoadingCard } from "@/layout/PageStatus";
import { useSession } from "@/session/SessionGate";

/** One custom field. The address can have any `name`. */
export function CustomFieldPage({ name }: { name: string }) {
  const { t } = useTranslation();
  const { data, error, isPlaceholderData, isFetchedAfterMount, refetch } = useQuery(
    customFieldsQuery(useSession()),
  );
  const field = data?.fields.find((other) => other.name === name);
  if (data && field) {
    return (
      <>
        <PageHeader
          title={titleOf(field)}
          subtitle={field.label ? field.name : undefined}
          badge={<Badge>{t("fields.badge")}</Badge>}
        />
        <FieldCard field={field} publication={data.publication} isCurrent={!isPlaceholderData} />
      </>
    );
  }
  if (error) {
    return <LoadError error={error} onRetry={() => void refetch()} />;
  }
  if (!isFetchedAfterMount) {
    // An older list does not have a field that was just added.
    return <LoadingCard />;
  }
  return (
    <Message title={t("fields.missing")} description={<p>{t("fields.missingText")}</p>}>
      <Link to="/custom-fields" className={buttonVariants()}>
        {t("fields.goToList")}
      </Link>
    </Message>
  );
}
