import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  type ErrorComponentProps,
} from "@tanstack/react-router";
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
});

const homeRoute = createRoute({
  getParentRoute: () => sessionRoute,
  path: "/",
  component: HomePage,
});

const credentialsRoute = createRoute({
  getParentRoute: () => sessionRoute,
  path: "/credentials",
  component: CredentialsPage,
});

const notFoundRoute = createRoute({
  getParentRoute: () => sessionRoute,
  path: "$",
  component: NotFoundPage,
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
}
