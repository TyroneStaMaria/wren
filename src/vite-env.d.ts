/// <reference types="vite/client" />

declare module "lodash.debounce" {
  function debounce<Args extends unknown[], Result>(
    func: (...args: Args) => Result,
    wait?: number,
    options?: { leading?: boolean; maxWait?: number; trailing?: boolean }
  ): ((...args: Args) => Result | undefined) & {
    cancel(): void;
    flush(): Result | undefined;
  };
  export default debounce;
}
