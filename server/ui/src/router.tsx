import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { PublicLayout } from "@/layout/PublicLayout";
import { CredentialsPage } from "@/pages/CredentialsPage";
import { ErrorPage } from "@/pages/ErrorPage";
import { HomePage } from "@/pages/HomePage";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { SessionGate } from "@/session/SessionGate";

const rootRoute = createRootRoute();

/** The parent of every page that needs a session. */
const sessionRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "session",
  component: () => (
    <SessionGate>
      <Outlet />
    </SessionGate>
  ),
  errorComponent: ({ error, reset }) => (
    <PublicLayout>
      <ErrorPage error={error} onRetry={reset} />
    </PublicLayout>
  ),
});

const homeRoute = createRoute({
  getParentRoute: () => sessionRoute,
  path: "/",
  component: HomePage,
  staticData: { title: (t) => t("app.home") },
});

const credentialsRoute = createRoute({
  getParentRoute: () => sessionRoute,
  path: "/credentials",
  component: CredentialsPage,
  staticData: { title: (t) => t("credentials.title") },
});

const notFoundRoute = createRoute({
  getParentRoute: () => sessionRoute,
  path: "$",
  component: NotFoundPage,
  staticData: { title: (t) => t("notFound.title") },
});

export function createAppRouter() {
  return createRouter({
    routeTree: rootRoute.addChildren([
      sessionRoute.addChildren([homeRoute, credentialsRoute, notFoundRoute]),
    ]),
    basepath: "/ui",
    defaultErrorComponent: ({ error, reset }: ErrorComponentProps) => (
      <ErrorPage error={error} onRetry={reset} />
    ),
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
  interface StaticDataRouteOption {
    /** The name of the page in the top bar. */
    title?: (t: TFunction) => string;
  }
}
