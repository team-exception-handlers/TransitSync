// AI contribution: 50% or more AI-generated
/**
 * Stand-in for ResizeObserver, which jsdom lacks, for tests that need Recharts
 * to draw (#275). Recharts draws nothing at 0 x 0, so this reports an
 * 800 x 280 box at once, as a browser would. Install it with
 * `vi.stubGlobal("ResizeObserver", SizedResizeObserver)`.
 */
export class SizedResizeObserver {
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element) {
    const entry = { target, contentRect: { width: 800, height: 280 } } as unknown as ResizeObserverEntry;
    this.callback([entry], this as unknown as ResizeObserver);
  }
  unobserve() { /* the reported size never changes */ }
  disconnect() { /* the reported size never changes */ }
}
