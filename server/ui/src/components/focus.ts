/** Move the focus to the first field that has one of these errors, once they are shown. */
export function focusFirstInvalid(form: HTMLElement | null, errors: object): void {
  if (Object.values(errors).some(Boolean)) {
    form?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }
}
