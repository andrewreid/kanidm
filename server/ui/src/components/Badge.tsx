export function Badge({ children }: { children: string }) {
  return (
    <span className="inline-flex min-h-6 items-center rounded-sm bg-secondary px-2 text-xs font-medium">
      {children}
    </span>
  );
}
