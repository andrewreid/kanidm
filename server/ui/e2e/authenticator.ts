import type { CDPSession, Page } from "@playwright/test";
import { generateKeyPairSync } from "node:crypto";

/** An authenticator that Chromium simulates. It confirms the user at once. */
export class Authenticator {
  readonly #session: CDPSession;
  readonly #authenticatorId: string;

  private constructor(session: CDPSession, authenticatorId: string) {
    this.#session = session;
    this.#authenticatorId = authenticatorId;
  }

  static async create(page: Page): Promise<Authenticator> {
    const session = await page.context().newCDPSession(page);
    await session.send("WebAuthn.enable");
    const { authenticatorId } = await session.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    return new Authenticator(session, authenticatorId);
  }

  /** Add a key that no server knows, and return its ID as base64url. */
  async addKey(): Promise<string> {
    const id = Buffer.from("synthetic-key");
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    await this.#session.send("WebAuthn.addCredential", {
      authenticatorId: this.#authenticatorId,
      credential: {
        credentialId: id.toString("base64"),
        isResidentCredential: false,
        rpId: "localhost",
        privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
        signCount: 1,
      },
    });
    return id.toString("base64url");
  }

  /** Whether the user touches the authenticator when it asks. */
  async setPresent(enabled: boolean): Promise<void> {
    await this.#session.send("WebAuthn.setAutomaticPresenceSimulation", {
      authenticatorId: this.#authenticatorId,
      enabled,
    });
  }

  /** Whether the authenticator recognises the user. */
  async setVerified(isUserVerified: boolean): Promise<void> {
    await this.#session.send("WebAuthn.setUserVerified", {
      authenticatorId: this.#authenticatorId,
      isUserVerified,
    });
  }
}
