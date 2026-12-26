import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const buttonVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md border text-base font-medium whitespace-nowrap select-none disabled:cursor-not-allowed disabled:opacity-55 aria-disabled:cursor-not-allowed aria-disabled:opacity-55 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "border-primary bg-primary text-primary-foreground hover:opacity-90",
        outline: "bg-card hover:bg-muted",
        ghost: "border-transparent hover:bg-muted",
        destructive: "border-destructive-solid bg-destructive-solid text-white hover:opacity-90",
        /** For one of several things in a list. */
        remove: "border-transparent text-destructive hover:bg-destructive-soft",
        link: "border-transparent text-link hover:underline",
      },
      size: {
        default: "min-h-10 px-3.5 max-md:min-h-11",
        icon: "size-10 max-md:size-11",
        /** For a link in or below text. */
        inline: "min-h-6",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
