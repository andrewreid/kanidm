import { useState } from "react";
import { useTranslation } from "react-i18next";
import { removeImage, setImage } from "@/api/oauth2Clients";
import { ApiError } from "@/api/request";
import { ActionDialog } from "@/administration/ActionDialog";
import type { EntryState } from "@/administration/EntryPage";
import { useDialog } from "@/administration/useDialog";
import { ApplicationIcon } from "@/components/ApplicationIcon";
import { Card } from "@/components/Card";
import { Field } from "@/components/Field";
import { Button } from "@/components/ui/button";
import { titleOf } from "@/entry/describe";

const TYPES = ["image/png", "image/jpeg", "image/gif", "image/svg+xml", "image/webp"];
const MAX_BYTES = 256 * 1024;

/** The image of an application on the applications page. */
export function ImageCard({ state }: { state: EntryState }) {
  const { t } = useTranslation();
  const { entry } = state;
  const { image } = entry.client;
  const { dialog, isOffered, open, close } = useDialog<"set" | "remove">(
    state,
    entry.canChange("image"),
    t("clients.denied"),
  );
  return (
    <Card className="flex flex-wrap items-center gap-4">
      <ApplicationIcon image={image} name={titleOf(entry)} className="size-14" />
      <div className="flex-[1_1_16.25rem]">
        <h2 className="text-lg font-semibold">{t("clients.image")}</h2>
        <p className="text-muted-foreground">
          {t("clients.imageText")} {!image && t("clients.noImageText")}
        </p>
      </div>
      {isOffered && (
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => open("set")}>
            {image ? t("actions.change") : t("clients.addImage")}
          </Button>
          {image && (
            <Button
              variant="remove"
              aria-label={t("clients.removeImage")}
              onClick={() => open("remove")}
            >
              {t("actions.remove")}
            </Button>
          )}
        </div>
      )}
      {dialog === "set" && (
        <SetImageDialog uuid={entry.uuid} hasImage={image !== null} onClose={close} />
      )}
      {dialog === "remove" && (
        <ActionDialog
          title={t("clients.removeImageTitle")}
          description={t("clients.removeImageText")}
          action={t("actions.remove")}
          isDestructive
          change={() => removeImage(entry.uuid)}
          done={t("entries.removed")}
          refused={t("clients.refused")}
          onClose={close}
        />
      )}
    </Card>
  );
}

function SetImageDialog({
  uuid,
  hasImage,
  onClose,
}: {
  uuid: string;
  hasImage: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [file, setFile] = useState<File | null>(null);
  const check = () => {
    if (!file) {
      return t("clients.chooseImage");
    }
    return TYPES.includes(file.type) && file.size <= MAX_BYTES ? null : t("clients.invalidImage");
  };
  return (
    <ActionDialog
      title={hasImage ? t("clients.changeImageTitle") : t("clients.addImageTitle")}
      description={t("clients.setImageText")}
      action={t("actions.save")}
      change={async () => file && setImage(uuid, file)}
      done={t("profile.saved")}
      refused={t("clients.refused")}
      check={() => ({ file: check() })}
      // The server also checks the dimensions and what is in the file.
      problemsOf={(error) => ({
        file: error instanceof ApiError && error.status === 400 ? t("clients.invalidImage") : null,
      })}
      onClose={onClose}
    >
      {({ problems, isPending }) => (
        <Field
          label={t("clients.image")}
          error={problems["file"]}
          name="image"
          type="file"
          accept={TYPES.join()}
          disabled={isPending}
          className="py-2"
          onChange={(event) => setFile(event.target.files?.[0] ?? null)}
        />
      )}
    </ActionDialog>
  );
}
