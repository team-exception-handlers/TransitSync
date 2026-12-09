// AI contribution: 50% or more AI-generated
/**
 * Stand-in for ResizeObserver, which jsdom lacks, for tests that need Recharts
 * to draw (#275). Recharts draws nothing at 0 x 0, so this reports an
 * 800 x 280 box at once, as a browser would. Install it with
 * `vi.stubGlobal("ResizeObserver", SizedResizeObserver)`.
 *
 * Since Recharts 3.11.3 the observer only signals a resize and Recharts then
 * reads clientWidth and clientHeight, which jsdom always reports as 0, so
 * observe() also gives the watched element that size.
 */
export class SizedResizeObserver {
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element) {
    Object.defineProperty(target, "clientWidth", { configurable: true, value: 800 });
    Object.defineProperty(target, "clientHeight", { configurable: true, value: 280 });
    const entry = { target, contentRect: { width: 800, height: 280 } } as unknown as ResizeObserverEntry;
    this.callback([entry], this as unknown as ResizeObserver);
  }
  unobserve() { /* the reported size never changes */ }
  disconnect() { /* the reported size never changes */ }
}
