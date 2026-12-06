import { spawn } from "node:child_process";

/**
 * Opens `url` in the default browser, with the platform's own opener and no
 * shell. Resolves false when there's no opener (a server, a container); the
 * caller then asks the user to open it.
 */
export function openBrowser(
  url: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const { command, args, verbatim } = opener(url, platform);
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: "ignore",
      detached: true,
      windowsVerbatimArguments: verbatim,
    });
    child.once("error", () => resolve(false));
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}

/**
 * The command that opens `url`. On Windows `start` is built into cmd, and the
 * `""` before the URL is the window title it expects first. Node would quote
 * that `""` again (`"\"\""`), so the line goes to cmd as written; `&` is
 * escaped for cmd, and the URL is ours (`http://127.0.0.1:<port>/`).
 */
export function opener(
  url: string,
  platform: NodeJS.Platform,
): { command: string; args: string[]; verbatim: boolean } {
  if (platform === "darwin") return { command: "open", args: [url], verbatim: false };
  if (platform === "win32") {
    return {
      command: "cmd",
      args: ["/c", "start", '""', url.replaceAll("&", "^&")],
      verbatim: true,
    };
  }
  return { command: "xdg-open", args: [url], verbatim: false };
}

/** Resolves on Ctrl+C or SIGTERM: the end of `shakedown view`. */
export function waitForStop(): Promise<void> {
  return new Promise((resolve) => {
    const stop = () => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolve();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}
