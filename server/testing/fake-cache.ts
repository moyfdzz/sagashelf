import { vi } from "vitest";

/** A Cache API double that keeps what it is given, by address, and counts its calls. */
export function fakeCache() {
  const store = new Map<string, Response>();
  const spy = {
    match: vi.fn(async (request: Request) => store.get(request.url)?.clone()),
    put: vi.fn(async (request: Request, response: Response) => {
      store.set(request.url, response);
    }),
  };
  return { cache: spy as unknown as Cache, store, spy };
}
