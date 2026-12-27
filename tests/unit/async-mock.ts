import { vi } from "vitest";

/** Mocks an async function. An error thrown while answering rejects, as a failed request does. */
export const asyncMock = <Args extends unknown[], Answer>(answer: (...args: Args) => Answer) =>
  vi.fn(
    (...args: Args) =>
      new Promise<Answer>((resolve) => {
        resolve(answer(...args));
      })
  );
