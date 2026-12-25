import type { Page } from "@playwright/test";
import { Authenticator } from "../authenticator.ts";
import {
  ALICE,
  BACKUP_CODE,
  CODE,
  OPERATION_ID,
  PASSWORD,
  denied,
  expect,
  json,
  returnToPage,
  state,
  test,
  unreachable,
} from "./api.ts";
import { checkAccessibility } from "./accessibility.ts";

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const alert = (page: Page) => page.getByRole("alert");
const username = (page: Page) => page.getByLabel("Username");
const password = (page: Page) => page.getByLabel("Password", { exact: true });
const code = (page: Page) => page.getByLabel("Authenticator code");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

/** Submit the username with the keyboard. */
async function begin(page: Page, name = "alice") {
  await expect(username(page)).toBeFocused();
  await username(page).fill(name);
  await page.keyboard.press("Enter");
}

test.beforeEach(({ api }) => {
  api.session = json({ state: "anonymous" });
});

test("password and code, with the keyboard only", async ({ page, api }) => {
  await page.goto("/ui/login");
  await expect(heading(page)).toHaveText("Sign in to Example");
  await expect(page).toHaveTitle("Sign in to Example – Example");
  await expect(username(page)).toHaveAttribute("autocomplete", "username");
  await begin(page);

  await expect(page.getByText("as alice")).toBeVisible();
  await expect(button(page, "Use a passkey")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(button(page, "Use password and code")).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(code(page)).toBeFocused();
  await expect(code(page)).toHaveAttribute("autocomplete", "one-time-code");
  await expect(password(page)).toHaveAttribute("autocomplete", "current-password");
  await page.keyboard.type("012 345");
  await page.keyboard.press("Tab");
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press("Enter");

  await expect(heading(page)).toHaveText("Welcome, Alice");
  await expect(heading(page)).toBeFocused();
  expect(api.login.requests).toEqual([
    { step: { init2: { username: "alice", issue: "cookie", privileged: false } } },
    { step: { begin: "passwordmfa" } },
    { step: { cred: { totp: Number(CODE) } } },
    { step: { cred: { password: PASSWORD } } },
  ]);
  expect(api.login.queries[0]).toBe("?return_to=%2Fui");
});

test("password only", async ({ page, api }) => {
  api.login.methods = ["password"];
  await page.goto("/ui/login");
  await begin(page);
  await expect(password(page)).toBeFocused();
  await expect(code(page)).toHaveCount(0);
  await expect(button(page, "Use another method")).toHaveCount(0);
  await password(page).fill(PASSWORD);
  await button(page, "Sign in").click();
  await expect(heading(page)).toHaveText("Welcome, Alice");
});

test("password and backup code", async ({ page, api }) => {
  api.login.methods = ["passwordmfa", "passwordbackupcode"];
  await page.goto("/ui/login");
  await begin(page);
  await button(page, "Use password and code").click();
  await code(page).fill(CODE);
  await button(page, "Use another method").click();
  await button(page, "Use password and backup code").click();
  const backupCode = page.getByLabel("Backup code");
  await expect(backupCode).toBeFocused();
  await expect(backupCode).toHaveValue("");
  await backupCode.fill("wrong");
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(alert(page)).toHaveText("Incorrect backup code. Each one works only once.");
  await expect(backupCode).toBeFocused();
  await backupCode.fill(BACKUP_CODE);
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("Welcome, Alice");
});

test("passkey", async ({ page, api }) => {
  const authenticator = await Authenticator.create(page);
  api.login.keyId = await authenticator.addKey();
  await page.goto("/ui/login");
  await begin(page);
  await button(page, "Use a passkey").click();
  await expect(heading(page)).toHaveText("Welcome, Alice");
  expect(api.login.requests).toHaveLength(3);
});

test("security key and password", async ({ page, api }) => {
  const authenticator = await Authenticator.create(page);
  api.login.keyId = await authenticator.addKey();
  api.login.methods = ["passwordsecuritykey"];
  await page.goto("/ui/login");
  await begin(page);
  await expect(password(page)).toBeFocused();
  await password(page).fill("wrong");
  await page.keyboard.press("Enter");

  // Both are needed again.
  await expect(alert(page)).toContainText("Incorrect password. Try again.");
  await expect(button(page, "Use security key")).toBeFocused();
  await page.keyboard.press("Enter");
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("Welcome, Alice");
});

test("waiting for a passkey, and choosing another method", async ({ page, api }) => {
  const authenticator = await Authenticator.create(page);
  api.login.keyId = await authenticator.addKey();
  await authenticator.setPresent(false);
  await page.goto("/ui/login");
  await begin(page);
  await button(page, "Use a passkey").click();
  await expect(page.getByText("Follow your browser's steps to use your passkey.")).toBeVisible();
  await expect(button(page, "Use a passkey")).toBeDisabled();
  await expect(button(page, "Use a passkey")).toBeFocused();

  await button(page, "Use another method").click();
  await expect(alert(page)).toHaveCount(0);
  await button(page, "Use password and code").click();
  await code(page).fill(CODE);
  await password(page).fill(PASSWORD);

  // The earlier request no longer has any effect.
  await authenticator.setPresent(true);
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("Welcome, Alice");
  expect(JSON.stringify(api.login.requests)).not.toContain("rawId");
});

test("leaving while waiting for a passkey", async ({ page, api }) => {
  const authenticator = await Authenticator.create(page);
  api.login.keyId = await authenticator.addKey();
  await authenticator.setPresent(false);
  await page.goto("/ui/login");
  await begin(page);
  await button(page, "Use a passkey").click();
  await expect(button(page, "Use a passkey")).toBeDisabled();
  await button(page, "Not you?").click();
  await expect(username(page)).toBeFocused();
  await expect(username(page)).toHaveValue("alice");
  await expect(alert(page)).toHaveCount(0);
  await authenticator.setPresent(true);
  await expect(heading(page)).toHaveText("Sign in to Example");
  expect(api.login.requests).toHaveLength(2);
});

test("cancelled passkey, then tried again", async ({ page, api }) => {
  const authenticator = await Authenticator.create(page);
  api.login.keyId = await authenticator.addKey();
  await authenticator.setVerified(false);
  await page.goto("/ui/login");
  await begin(page);
  await button(page, "Use a passkey").click();
  await expect(alert(page)).toContainText("The request was cancelled");
  await expect(button(page, "Use a passkey")).toBeEnabled();
  await expect(button(page, "Use a passkey")).toBeFocused();
  await authenticator.setVerified(true);
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("Welcome, Alice");
  // The login on the server was still the same.
  expect(api.login.requests).toHaveLength(3);
});

test("passkey that takes too long", async ({ page, api }) => {
  await page.addInitScript(() => {
    navigator.credentials.get = async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      throw new DOMException("", "NotAllowedError");
    };
  });
  api.login.keyTimeout = 50;
  await page.goto("/ui/login");
  await begin(page);
  await button(page, "Use a passkey").click();
  await expect(alert(page)).toContainText("didn't answer in time");
});

test("browser without passkeys", async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(window, "PublicKeyCredential"));
  await page.goto("/ui/login");
  await begin(page);
  await button(page, "Use a passkey").click();
  await expect(alert(page)).toContainText("This browser can't use passkeys");
  await button(page, "Use another method").click();
  await expect(button(page, "Use a passkey")).toBeFocused();
});

test("passkey that the server does not accept", async ({ page, api }) => {
  const authenticator = await Authenticator.create(page);
  api.login.keyId = await authenticator.addKey();
  await page.goto("/ui/login");
  await begin(page);
  await expect(button(page, "Use a passkey")).toBeVisible();
  api.login.answers.push(
    state({
      continue: [
        {
          passkey: {
            publicKey: {
              challenge: "AAAA",
              rpId: "localhost",
              allowCredentials: [{ type: "public-key", id: api.login.keyId }],
              userVerification: "required",
            },
          },
        },
      ],
    }),
    denied("invalid webauthn authentication"),
  );
  await button(page, "Use a passkey").click();
  await expect(alert(page)).toContainText("wasn't accepted");
  await button(page, "Use a passkey").click();
  await expect(heading(page)).toHaveText("Welcome, Alice");
});

test("external provider", async ({ page, api, problems }) => {
  api.login.methods = ["oauth2trust"];
  const location = "https://provider.example/authorise?state=synthetic";
  await page.route("https://provider.example/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>Provider</h1>" }),
  );
  await page.goto("/ui/login?return_to=/ui/credentials");
  await expect(username(page)).toBeVisible();
  api.login.answers.push(state({ choose: ["oauth2trust"] }), state({ external: { location } }));
  await begin(page);
  await expect(page).toHaveURL(location);
  expect(api.login.queries[0]).toBe("?return_to=%2Fui%2Fcredentials");
  expect(problems).toEqual(["Request to another origin: https://provider.example"]);
  problems.length = 0;

  await page.goBack();
  await expect(username(page)).toBeVisible();
});

for (const location of ["javascript:document.title='x'", "http://provider.example/"]) {
  test(`external provider at ${location}`, async ({ page, api }) => {
    await page.goto("/ui/login");
    api.login.answers.push(state({ choose: ["oauth2trust"] }), state({ external: { location } }));
    await begin(page);
    await expect(alert(page)).toContainText("doesn't understand");
    await expect(page).toHaveURL("/ui/login");
  });
}

test("wrong code, then wrong password", async ({ page, api }) => {
  await page.goto("/ui/login");
  await begin(page);
  await button(page, "Use password and code").click();
  await code(page).fill("999999");
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(alert(page)).toHaveText("Incorrect code. Enter the code that your app shows now.");
  await expect(code(page)).toHaveAccessibleDescription(/^Incorrect code/);
  await expect(code(page)).toHaveAttribute("aria-invalid", "true");
  await expect(code(page)).toBeFocused();
  await expect(code(page)).toHaveValue("");
  await expect(password(page)).toHaveValue("");
  // The password was not sent, and nothing was tried again.
  expect(api.login.requests).toHaveLength(3);

  await code(page).fill(CODE);
  await password(page).fill("wrong");
  await page.keyboard.press("Enter");
  await expect(alert(page)).toHaveText("Incorrect password. Try again.");
  await expect(password(page)).toHaveAccessibleDescription("Incorrect password. Try again.");
  await expect(code(page)).toBeFocused();
  await expect(password(page)).toHaveValue("");
  expect(api.login.requests).toHaveLength(7);

  await code(page).fill(CODE);
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("Welcome, Alice");
});

test("missing values", async ({ page, api }) => {
  await page.goto("/ui/login");
  await begin(page, "  ");
  await expect(username(page)).toHaveAccessibleDescription("Enter your username.");
  await expect(username(page)).toBeFocused();
  expect(api.login.requests).toEqual([]);
  await begin(page);
  await button(page, "Use password and code").click();
  await button(page, "Sign in").click();
  await expect(code(page)).toHaveAccessibleDescription(/^Enter the code/);
  await expect(password(page)).toHaveAccessibleDescription("Enter your password.");
  await expect(code(page)).toBeFocused();
  await code(page).fill(CODE);
  await page.keyboard.press("Enter");
  await expect(password(page)).toBeFocused();
  await expect(alert(page)).toHaveCount(1);
  // What is valid stays.
  await expect(code(page)).toHaveValue(CODE);
  expect(api.login.requests).toHaveLength(2);
});

test("unknown username", async ({ page }) => {
  await page.goto("/ui/login");
  await begin(page, "nobody");
  await expect(username(page)).toHaveAccessibleDescription(
    "There is no account with this username.",
  );
  await begin(page);
  await expect(button(page, "Use a passkey")).toBeFocused();
});

for (const [reason, text] of [
  ["account expired", "This account is not active."],
  ["invalid credential state", "This account has no way to sign in yet."],
  ["something new", "The server didn't accept this."],
] as const) {
  test(`denied before choosing a method: ${reason}`, async ({ page, api }) => {
    await page.goto("/ui/login");
    api.login.answers.push(denied(reason));
    await begin(page);
    await expect(alert(page)).toContainText("You're not signed in");
    await expect(alert(page)).toContainText(text);
    await expect(username(page)).toBeFocused();
  });
}

for (const [reason, text] of [
  ["Account is temporarily locked", "There were too many failed attempts."],
  ["password is in badlist", "This password is known to be unsafe"],
  ["the credential no longer meets account policy requirements", "no longer meets the rules"],
] as const) {
  test(`denied after sending credentials: ${reason}`, async ({ page, api }) => {
    api.login.methods = ["password"];
    await page.goto("/ui/login");
    await begin(page);
    await expect(password(page)).toBeFocused();
    api.login.answers.push(denied(reason));
    await password(page).fill(PASSWORD);
    await page.keyboard.press("Enter");
    await expect(alert(page)).toContainText(text);
    await expect(password(page)).toBeFocused();
    await expect(password(page)).toHaveValue("");
  });
}

test("account with no supported method", async ({ page, api }) => {
  api.login.methods = ["anonymous"];
  await page.goto("/ui/login");
  await begin(page);
  await expect(alert(page)).toContainText("This account can't sign in here.");
});

test("interrupted sign-in", async ({ page, api }) => {
  await page.goto("/ui/login");
  await begin(page);
  await button(page, "Use password and code").click();
  await expect(code(page)).toBeFocused();
  api.login.answers.push(json("invalidsessionstate", 500));
  await code(page).fill(CODE);
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(alert(page)).toContainText("It took too long");
  await expect(code(page)).toHaveValue("");
  await code(page).fill(CODE);
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("Welcome, Alice");
});

test("server error and unexpected answer", async ({ page, api }) => {
  await page.goto("/ui/login");
  api.login.answers.push(json("invalidstate", 500), state({ future: "" }));
  await begin(page);
  await expect(alert(page)).toContainText("give your administrator this operation ID");
  await expect(alert(page)).toContainText(OPERATION_ID);
  await begin(page);
  await expect(alert(page)).toContainText("doesn't understand");
});

test("answer that is lost", async ({ page, api }) => {
  api.login.methods = ["password"];
  await page.goto("/ui/login");
  await begin(page);
  await expect(password(page)).toBeFocused();
  api.login.answers.push(unreachable);
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(alert(page)).toContainText("Can't reach the server");
  await expect(password(page)).toHaveValue("");
  expect(api.login.requests).toHaveLength(3);

  // The server can sign the user in even though its answer is lost.
  api.login.answers.push(
    state({ choose: ["password"] }),
    state({ continue: ["password"] }),
    async (route) => {
      api.session = json(ALICE);
      await unreachable(route);
    },
  );
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("Welcome, Alice");
});

test("success without a session", async ({ page, api }) => {
  api.login.methods = ["password"];
  await page.goto("/ui/login");
  await begin(page);
  await expect(password(page)).toBeFocused();
  api.login.answers.push(state({ success: "" }));
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(alert(page)).toContainText("there is no session");
  await expect(heading(page)).toHaveText("Sign in to Example");
});

test("submitting twice", async ({ page, api }) => {
  api.login.methods = ["password"];
  await page.goto("/ui/login");
  await begin(page);
  await password(page).fill(PASSWORD);
  const { promise, resolve } = Promise.withResolvers<void>();
  api.login.answers.push(async (route) => {
    await promise;
    api.session = json(ALICE);
    await state({ success: "" })(route);
  });
  await page.keyboard.press("Enter");
  await expect(button(page, "Sign in")).toBeDisabled();
  await expect(button(page, "Not you?")).toBeDisabled();
  await page.keyboard.press("Enter");
  await button(page, "Sign in").click({ force: true });
  resolve();
  await expect(heading(page)).toHaveText("Welcome, Alice");
  expect(api.login.requests).toHaveLength(3);
});

test("passwords and codes are not kept", async ({ page, api }) => {
  const logs: string[] = [];
  page.on("console", (message) => logs.push(message.text()));
  await page.goto("/ui/login?return_to=/ui/credentials");
  await begin(page);
  await button(page, "Use password and code").click();
  api.login.answers.push(json("invalidstate", 500));
  await code(page).fill(CODE);
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(alert(page)).toContainText(OPERATION_ID);
  await code(page).fill(CODE);
  await password(page).fill(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("Credentials");
  const kept = await page.evaluate(() =>
    JSON.stringify([
      location.href,
      history.state,
      document.cookie,
      Object.entries(localStorage),
      Object.entries(sessionStorage),
      document.documentElement.outerHTML,
    ]),
  );
  for (const text of [kept, logs.join()]) {
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(CODE);
  }
});

test.describe("return destination", () => {
  async function signIn(page: Page) {
    await begin(page);
    await button(page, "Use password and code").click();
    await code(page).fill(CODE);
    await password(page).fill(PASSWORD);
    await page.keyboard.press("Enter");
  }

  test("a page that needs a session", async ({ page, api }) => {
    await page.goto("/ui/credentials");
    await expect(page).toHaveURL("/ui/login?return_to=%2Fui%2Fcredentials");
    await signIn(page);
    await expect(heading(page)).toHaveText("Credentials");
    await expect(page).toHaveURL("/ui/credentials");
    expect(api.login.queries[0]).toBe("?return_to=%2Fui%2Fcredentials");

    // The login page is not in the history.
    await page.goBack();
    await expect(page).toHaveURL("about:blank");
  });

  test("a page whose session ended", async ({ page, api }) => {
    api.session = json(ALICE);
    await page.goto("/ui/credentials");
    await expect(heading(page)).toHaveText("Credentials");
    api.session = json({ state: "expired" });
    await page.evaluate(returnToPage);
    await expect(heading(page)).toHaveText("Your session has ended");
    await page.getByRole("link", { name: "Sign in" }).click();
    await signIn(page);
    await expect(heading(page)).toHaveText("Credentials");
  });

  for (const address of [
    "https://evil.example/ui",
    "//evil.example/ui",
    "/\\evil.example/ui",
    "/v1/logout",
    "/ui/../v1/logout",
    "/ui/login",
    "javascript:alert(1)",
  ]) {
    test(`not ${address}`, async ({ page }) => {
      await page.goto(`/ui/login?return_to=${encodeURIComponent(address)}`);
      await signIn(page);
      await expect(heading(page)).toHaveText("Welcome, Alice");
      await expect(page).toHaveURL(/:\d+\/ui\/?$/);
    });
  }

  test("already signed in", async ({ page, api }) => {
    api.session = json(ALICE);
    await page.goto("/ui/login?return_to=/ui/credentials");
    await expect(heading(page)).toHaveText("Credentials");
    await page.goto("/ui/login");
    await expect(heading(page)).toHaveText("Welcome, Alice");
  });

  test("signed in from another tab", async ({ page, api }) => {
    await page.goto("/ui/login?return_to=/ui/credentials");
    await begin(page);
    await expect(button(page, "Use a passkey")).toBeVisible();
    api.session = json(ALICE);
    await page.evaluate(returnToPage);
    await expect(heading(page)).toHaveText("Credentials");
  });
});

test.describe("external provider that failed", () => {
  const address = `/ui/login/external-failed?opid=${OPERATION_ID}`;

  test("without a session", async ({ page }) => {
    await page.goto(address);
    await expect(heading(page)).toHaveText("Signing in didn't finish");
    await expect(page.getByText(OPERATION_ID)).toBeVisible();
    await page.getByRole("link", { name: "Try again" }).click();
    await expect(username(page)).toBeFocused();
    await expect(page).toHaveURL("/ui/login");
  });

  test("with a session", async ({ page, api }) => {
    api.session = json(ALICE);
    await page.goto(address);
    await expect(heading(page)).toHaveText("Signing in didn't finish");
    await expect(page.getByText(OPERATION_ID)).toBeVisible();
    await expect(page.getByRole("link", { name: "Try again" })).toHaveCount(0);
    await page.getByRole("link", { name: "Go to the home page" }).click();
    await expect(heading(page)).toHaveText("Welcome, Alice");
  });

  for (const opid of ["Call 555-0100", "<b>x</b>", `${OPERATION_ID}0`, "1", ""]) {
    test(`with the operation ID ${JSON.stringify(opid)}`, async ({ page }) => {
      await page.goto(`/ui/login/external-failed?opid=${encodeURIComponent(opid)}`);
      await expect(heading(page)).toHaveText("Signing in didn't finish");
      await expect(page.getByText("operation ID")).toHaveCount(0);
      await expect(page.getByRole("main")).not.toContainText("555-0100");
    });
  }
});

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`accessibility in the ${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test("username", async ({ page }) => {
      await page.goto("/ui/login");
      await begin(page, "nobody");
      await expect(alert(page)).toBeVisible();
      await checkAccessibility(page);
    });

    test("methods", async ({ page, api }) => {
      api.login.methods = [
        "passkey",
        "passwordsecuritykey",
        "passwordmfa",
        "passwordbackupcode",
        "oauth2trust",
      ];
      await page.goto("/ui/login");
      await username(page).fill("alice");
      await page.keyboard.press("Enter");
      await expect(button(page, "Use another provider")).toBeVisible();
      await checkAccessibility(page);
    });

    test("code and password", async ({ page }) => {
      await page.goto("/ui/login");
      await begin(page);
      await button(page, "Use password and code").click();
      await checkAccessibility(page);
      await button(page, "Sign in").click();
      await expect(alert(page)).toHaveCount(2);
      await checkAccessibility(page);
    });

    test("passkey", async ({ page }) => {
      await Authenticator.create(page);
      await page.addInitScript(() => {
        navigator.credentials.get = async () => {
          throw new DOMException("", "NotAllowedError");
        };
      });
      await page.goto("/ui/login");
      await begin(page);
      await button(page, "Use a passkey").click();
      await expect(alert(page)).toBeVisible();
      await checkAccessibility(page);
    });

    test("external provider that failed", async ({ page }) => {
      await page.goto(`/ui/login/external-failed?opid=${OPERATION_ID}`);
      await expect(heading(page)).toBeVisible();
      await checkAccessibility(page);
    });
  });
}
