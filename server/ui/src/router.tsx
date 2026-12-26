import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { parseUuid } from "@/api/uuid";
import { PublicLayout } from "@/layout/PublicLayout";
import { AuthoriseFailedPage, AuthorisePage } from "@/pages/AuthorisePage";
import { CredentialsPage } from "@/pages/CredentialsPage";
import { ErrorPage } from "@/pages/ErrorPage";
import { ExternalFailedPage } from "@/pages/ExternalFailedPage";
import { HomePage } from "@/pages/HomePage";
import { LoginPage } from "@/pages/LoginPage";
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

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginPage,
  // `safeReturnTo` decides whether to use it.
  validateSearch: ({ return_to }): { return_to?: string } =>
    typeof return_to === "string" ? { return_to } : {},
});

/**
 * Another site can choose this, so do not show any other text. The router keeps the original value of
 * a parameter that is missing here.
 */
const validateOperationId = ({ opid }: Record<string, unknown>): { opid: string | undefined } => ({
  opid: parseUuid(opid) ?? undefined,
});

const externalFailedRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login/external-failed",
  component: ExternalFailedPage,
  validateSearch: validateOperationId,
});

const authoriseRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/authorise",
  component: AuthorisePage,
  validateSearch: ({ tx }): { tx: string | undefined } => ({ tx: parseUuid(tx) ?? undefined }),
});

const authoriseFailedRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/authorise/failed",
  component: AuthoriseFailedPage,
  validateSearch: validateOperationId,
});

export function createAppRouter() {
  return createRouter({
    routeTree: rootRoute.addChildren([
      sessionRoute.addChildren([homeRoute, credentialsRoute, notFoundRoute]),
      loginRoute,
      externalFailedRoute,
      authoriseRoute,
      authoriseFailedRoute,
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
