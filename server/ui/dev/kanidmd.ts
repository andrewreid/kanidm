/**
 * Run a disposable kanidmd for the web client, with an empty database and synthetic accounts.
 * Its origin is the address of the client, so that the request origin check sees what it would see
 * in production.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:https";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Accounts } from "./accounts.ts";
import {
  CA_FILE,
  CERT_FILE,
  CLIENT_ORIGIN,
  KEY_FILE,
  LOCK_PORT,
  LOGINS_FILE,
  SERVER_ORIGIN,
  SERVER_PORT,
  STATE_DIR,
  type Login,
  type Logins,
} from "./settings.ts";

const REPOSITORY = join(import.meta.dirname, "..", "..", "..");
const CONFIG_FILE = join(STATE_DIR, "server.toml");

const CONFIG = `
version = "2"
bindaddress = "127.0.0.1:${SERVER_PORT}"
# Relative to the working directory, because the length of a socket path is limited.
adminbindpath = "./admin.sock"
domain = "localhost"
origin = "${CLIENT_ORIGIN}"
schema_manifest_publisher = "${CLIENT_ORIGIN}"
db_path = "${join(STATE_DIR, "kanidm.db")}"
migration_path = "${join(STATE_DIR, "migrations.d")}"
tls_chain = "${CERT_FILE}"
tls_key = "${KEY_FILE}"
`;

// kanidmd reads settings from KANIDM_* variables. Those of the user belong to another server.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("KANIDM_")),
);

let isStopping = false;
let running: ChildProcess[] = [];

function cargo(args: string[], stdout: "inherit" | "pipe"): ChildProcess {
  if (isStopping) {
    throw new Error("Stopped");
  }
  const manifest = ["--manifest-path", join(REPOSITORY, "Cargo.toml")];
  const child = spawn(
    "cargo",
    ["run", "--quiet", "--locked", ...manifest, "-p", "daemon", "--bin", "kanidmd", "--", ...args],
    { cwd: STATE_DIR, env, stdio: ["ignore", stdout, "inherit"] },
  );
  running.push(child);
  child.once("close", () => (running = running.filter((other) => other !== child)));
  return child;
}

function stop(): void {
  isStopping = true;
  running.forEach((child) => child.kill("SIGTERM"));
}

/** Run a kanidmd command to completion, and return its output. */
async function kanidmd(...args: string[]): Promise<string> {
  const child = cargo([...args, "-c", CONFIG_FILE], "pipe");
  let output = "";
  child.stdout?.setEncoding("utf8").on("data", (data: string) => (output += data));
  const [code] = await once(child, "close");
  if (code !== 0) {
    throw new Error(`"kanidmd ${args.join(" ")}" failed`);
  }
  return output;
}

async function isRunning(ca: string): Promise<boolean> {
  try {
    const status = request(`${SERVER_ORIGIN}/status`, { ca }).end();
    const [response] = await once(status, "response");
    response.resume();
    return response.statusCode === 200;
  } catch {
    return false;
  }
}

/** Listen on a port, which fails if it is in use. The system releases it if this process ends. */
async function reservePort(port: number): Promise<() => void> {
  const listener = createServer((socket) => socket.destroy()).listen(port, "127.0.0.1");
  await once(listener, "listening");
  return () => void listener.close();
}

async function resetPassword(username: string): Promise<Login> {
  const output = await kanidmd("scripting", "recover-account", username);
  for (const line of output.split("\n")) {
    if (line.startsWith("{")) {
      const result: unknown = JSON.parse(line);
      if (typeof result === "object" && result && "output" in result) {
        return { username, password: String(result.output) };
      }
    }
  }
  throw new Error("kanidmd did not return a password");
}

async function run(): Promise<void> {
  await mkdir(join(STATE_DIR, "migrations.d"), { recursive: true, mode: 0o700 });
  await writeFile(CONFIG_FILE, CONFIG);

  console.log("Building kanidmd. This can take several minutes the first time.");
  await kanidmd("cert-generate");
  const ca = await readFile(CA_FILE, "utf8");

  const server = cargo(["server", "-c", CONFIG_FILE], "inherit");
  const stopped = once(server, "close");

  try {
    while (!(await isRunning(ca))) {
      if (server.exitCode !== null || server.signalCode !== null) {
        throw new Error("kanidmd did not start");
      }
      await sleep(250);
    }
    const administrator = await resetPassword("idm_admin");
    const accounts = await Accounts.signIn(administrator);
    // These are the simplest to use in development. The default policy requires more.
    await accounts.allowPasswordsAlone();
    await accounts.allowReadingMessages(administrator);
    const domainAdministrator = await resetPassword("admin");
    await (await Accounts.signIn(domainAdministrator)).enableAccountRequests();
    const logins: Logins = {
      administrator,
      domainAdministrator,
      person: await accounts.createWithPassword("alice", "Alice"),
      posixPerson: await accounts.createWithPassword("bob", "Bob"),
    };
    await accounts.enablePosix(logins.posixPerson);
    await writeFile(LOGINS_FILE, JSON.stringify(logins, null, 2), { mode: 0o600 });
    console.log(`Ready. The names and passwords of the accounts are in ${LOGINS_FILE}`);
  } catch (error) {
    server.kill("SIGTERM");
    throw error;
  } finally {
    await stopped;
  }
}

// Do this first, because another instance would be using the same directory.
const unlock = await reservePort(LOCK_PORT);
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, stop);
}
try {
  // Building can take minutes, so check now that kanidmd will be able to start.
  (await reservePort(SERVER_PORT))();
  await rm(STATE_DIR, { recursive: true, force: true });
  await run();
} catch (error) {
  // Stopping on request is not an error.
  if (!isStopping) {
    throw error;
  }
} finally {
  await rm(STATE_DIR, { recursive: true, force: true });
  unlock();
}
