import { setOwnerPassword, validateNewPassword } from "@/lib/auth";
import { loadConfigFromEnv } from "@/lib/config";
import { openDatabase } from "@/lib/db";
import { readSecretInput } from "./lib";

async function main(): Promise<void> {
  let password = await readSecretInput("New Pocketbook password (min 10 chars, input hidden): ");
  if (password.length === 0) {
    console.error("No password provided.");
    process.exitCode = 1;
    return;
  }
  if (process.stdin.isTTY && process.env.POCKETBOOK_NEW_PASSWORD === undefined) {
    const confirm = await readSecretInput("Confirm password: ");
    if (confirm !== password) {
      console.error("Passwords did not match.");
      process.exitCode = 1;
      return;
    }
  }
  const problem = validateNewPassword(password);
  if (problem) {
    console.error(problem);
    process.exitCode = 1;
    return;
  }
  const config = loadConfigFromEnv();
  const db = openDatabase(config.dbPath);
  try {
    await setOwnerPassword(db, password, config.bcryptCost);
    console.log("Owner password updated. All existing sessions were signed out.");
  } finally {
    db.close();
  }
  password = "";
}

main().catch((e: unknown) => {
  console.error(`set-password failed: ${e instanceof Error ? e.message : "unknown error"}`);
  process.exitCode = 1;
});
