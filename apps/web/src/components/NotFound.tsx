/** A final screen for a path that leads nowhere. */
export function NotFound({
  title = "Page not found",
  back,
}: {
  title?: string;
  back?: { href: string; label: string };
}) {
  return (
    <main className="phone">
      <h1 className="phone-title">{title}</h1>
      <a href={back?.href ?? "/"}>{back?.label ?? "Back to the start"}</a>
    </main>
  );
}
