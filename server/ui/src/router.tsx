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
import { ApplicationsPage } from "@/pages/ApplicationsPage";
import { AuthoriseFailedPage, AuthorisePage } from "@/pages/AuthorisePage";
import { CredentialsPage } from "@/pages/CredentialsPage";
import { ErrorPage } from "@/pages/ErrorPage";
import { ExternalFailedPage } from "@/pages/ExternalFailedPage";
import { LoginPage } from "@/pages/LoginPage";
import { NotFoundPage } from "@/pages/NotFoundPage";
import { ProfilePage } from "@/pages/ProfilePage";
import { RecoverPage } from "@/pages/RecoverPage";
import { ResetPage } from "@/pages/ResetPage";
import { RevokePage } from "@/pages/RevokePage";
import { SignupPage } from "@/pages/SignupPage";
import { VerifySignupPage } from "@/pages/VerifySignupPage";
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

const applicationsRoute = createRoute({
  getParentRoute: () => sessionRoute,
  path: "/",
  component: ApplicationsPage,
  staticData: { title: (t) => t("applications.title") },
});

const profileRoute = createRoute({
  getParentRoute: () => sessionRoute,
  path: "/profile",
  component: ProfilePage,
  staticData: { title: (t) => t("profile.title") },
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

const recoverRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/recover",
  component: RecoverPage,
});

const signupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/signup",
  component: SignupPage,
});

// `takeLinkToken` has removed the tokens from these addresses.
const verifySignupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/signup/verify",
  component: VerifySignupPage,
});

const resetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/reset",
  component: ResetPage,
});

const revokeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/revoke",
  component: RevokePage,
});

export function createAppRouter() {
  return createRouter({
    routeTree: rootRoute.addChildren([
      sessionRoute.addChildren([applicationsRoute, profileRoute, credentialsRoute, notFoundRoute]),
      loginRoute,
      externalFailedRoute,
      authoriseRoute,
      authoriseFailedRoute,
      recoverRoute,
      signupRoute,
      verifySignupRoute,
      resetRoute,
      revokeRoute,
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
