import { createApp, type App } from "../app";
import { createHandlers, type Handlers } from "./handlers";

interface PocketbookGlobal {
  pocketbook?: Promise<{ app: App; handlers: Handlers }>;
}

const globalStore = globalThis as unknown as PocketbookGlobal;

async function init(): Promise<{ app: App; handlers: Handlers }> {
  const app = await createApp();
  return { app, handlers: createHandlers(app) };
}

/** Lazily create and cache the app + handlers for this server process (survives dev hot reloads). */
export async function getInstance(): Promise<{ app: App; handlers: Handlers }> {
  if (!globalStore.pocketbook) {
    globalStore.pocketbook = init().catch((e) => {
      globalStore.pocketbook = undefined;
      throw e;
    });
  }
  return globalStore.pocketbook;
}

export async function getHandlers(): Promise<Handlers> {
  return (await getInstance()).handlers;
}
