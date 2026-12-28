import { Writable } from "node:stream";

/**
 * Read a password without echoing it: POCKETBOOK_NEW_PASSWORD env, piped stdin,
 * or an interactive hidden prompt.
 */
export async function readSecretInput(prompt: string): Promise<string> {
  const fromEnv = process.env.POCKETBOOK_NEW_PASSWORD;
  if (fromEnv !== undefined) return fromEnv;

  if (!process.stdin.isTTY) {
    let data = "";
    for await (const chunk of process.stdin) data += String(chunk);
    return data.replace(/\r?\n$/, "");
  }

  const mutable = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) process.stdout.write(chunk, encoding as BufferEncoding);
      callback();
    },
  });
  let muted = false;
  process.stdout.write(prompt);
  muted = true;
  const { createInterface } = await import("node:readline");
  const rl = createInterface({ input: process.stdin, output: mutable, terminal: true });
  try {
    const answer = await new Promise<string>((resolve) => {
      rl.question("", (value) => resolve(value));
    });
    process.stdout.write("\n");
    return answer;
  } finally {
    rl.close();
  }
}
