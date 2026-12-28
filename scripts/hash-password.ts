import { hashPassword, validateNewPassword } from "@/lib/auth";
import { readSecretInput } from "./lib";

async function main(): Promise<void> {
  const password = await readSecretInput("Password to hash (min 10 chars, input hidden): ");
  const problem = validateNewPassword(password);
  if (problem) {
    console.error(problem);
    process.exitCode = 1;
    return;
  }
  const hash = await hashPassword(password, 12);
  process.stdout.write(`${hash}\n`);
}

main().catch((e: unknown) => {
  console.error(`hash-password failed: ${e instanceof Error ? e.message : "unknown error"}`);
  process.exitCode = 1;
});
