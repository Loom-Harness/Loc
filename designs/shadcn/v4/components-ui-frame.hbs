// Auto-generated.  The frame around every routed page: a banner, an optional
// navigation region that collapses behind a toggle on narrow screens, the main
// region the routed page fills, an optional aside and a footer.
import * as React from "react";
import { Link as RouterLink, useLocation } from "react-router";
import { Menu } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface FrameProps {
  bannerStart?: React.ReactNode;
  bannerCenter?: React.ReactNode;
  bannerEnd?: React.ReactNode;
  hasBanner: boolean;
  nav?: React.ReactNode;
  aside?: React.ReactNode;
  footer?: React.ReactNode;
  skipLabel: string;
  toggleNavLabel: string;
  children: React.ReactNode;
}

export function Frame({
  bannerStart,
  bannerCenter,
  bannerEnd,
  hasBanner,
  nav,
  aside,
  footer,
  skipLabel,
  toggleNavLabel,
  children,
}: FrameProps) {
  const [opened, setOpened] = React.useState(false);
  // A followed link closes the collapsed navigation, so it does not cover the
  // page it opened.
  const { pathname } = useLocation();
  const [shownAt, setShownAt] = React.useState(pathname);
  if (shownAt !== pathname) {
    setShownAt(pathname);
    setOpened(false);
  }
  const toggle = nav ? (
    <Button
      variant="ghost"
      size="icon"
      className="sm:hidden"
      onClick={() => setOpened(!opened)}
      aria-label={toggleNavLabel}
      aria-expanded={opened}
      data-testid="nav-burger"
    >
      <Menu className="h-5 w-5" />
    </Button>
  ) : null;
  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:border focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium"
      >
        {skipLabel}
      </a>
      {hasBanner ? (
        <header className="sticky top-0 z-40 flex h-14 items-center gap-4 border-b bg-background px-4 lg:px-6">
          {toggle}
          <div className="flex min-w-0 items-center gap-2">{bannerStart}</div>
          <div className="flex flex-1 items-center justify-center gap-2">{bannerCenter}</div>
          <div className="flex shrink-0 items-center gap-2">{bannerEnd}</div>
        </header>
      ) : (
        toggle
      )}
      <div className="flex flex-1">
        {nav ? (
          <div
            data-testid="frame-nav"
            className={cn("w-60 shrink-0 border-r bg-background p-4 sm:block", opened ? "block" : "hidden")}
          >
            {nav}
          </div>
        ) : null}
        <main id="main-content" className="min-w-0 flex-1 p-4 lg:p-6">
          {children}
        </main>
        {aside ? <aside className="hidden w-64 shrink-0 border-l p-4 lg:block">{aside}</aside> : null}
      </div>
      {footer ? <footer className="border-t px-4 py-3 text-sm text-muted-foreground lg:px-6">{footer}</footer> : null}
    </div>
  );
}

export function NavSection({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="mt-2 mb-1 px-3 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}

/** A menu link: `aria-current="page"` and the active style on the link to the
 *  current page — and, unless `exact`, on the links to the pages below it. */
export function NavLink({
  to,
  exact,
  children,
  ...rest
}: { to: string; exact?: boolean; children: React.ReactNode; "data-testid"?: string }) {
  const { pathname } = useLocation();
  const active = exact ? pathname === to : pathname === to || pathname.startsWith(`${to.replace(/\/$/, "")}/`);
  return (
    <RouterLink
      to={to}
      aria-current={active ? "page" : undefined}
      className={cn(
        "rounded-md px-3 py-2 text-sm font-medium transition-colors",
        active ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
      )}
      {...rest}
    >
      {children}
    </RouterLink>
  );
}

/** The sub-frame of an area, inside the frame's main region: an optional top bar
 *  above a row of an optional side column and the routed page.  It adds no
 *  landmark; the frame's `<main>` already holds it. */
export function Subframe({
  side,
  top,
  children,
}: {
  side?: React.ReactNode;
  top?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4">
      {top ? (
        <div data-testid="subframe-top" className="border-b pb-3">
          {top}
        </div>
      ) : null}
      <div className="flex flex-col gap-4 md:flex-row">
        {side ? (
          <div data-testid="subframe-side" className="shrink-0 md:w-52">
            {side}
          </div>
        ) : null}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
