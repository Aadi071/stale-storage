import { SetupError } from "./types.js";

/** Only this computer. An address in the local network can be a server that others use. */
export function isLocal({ hostname }: URL): boolean {
  return /^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])$/i.test(hostname);
}

/** The address of the app. Stops when it is not on this computer, because the seed script uses the app for real. */
export function baseOf(given: string | undefined, allowHosts: readonly string[] = []): URL {
  if (given === undefined) throw new SetupError('Set "baseUrl", such as "http://localhost:4173"');
  let url: URL;
  try {
    url = new URL(given);
  } catch {
    throw new SetupError(`Not an address: ${given}. Set "baseUrl" to something like "http://localhost:4173"`);
  }
  if (!/^https?:$/.test(url.protocol)) throw new SetupError(`Not a web address: ${url.href}`);
  if (!isLocal(url) && !allowHosts.some((host) => [url.hostname, url.host].includes(host.toLowerCase()))) {
    throw new SetupError(`${url.host} is not this computer, and stale-storage uses the app for real. Nothing was opened.\nIf it is a test server, name it: --allow-host ${url.host}`);
  }
  return url;
}
