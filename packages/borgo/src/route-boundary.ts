// The boundary a page is rendered in, in the browser: router.ts says what it is for, and exports it. Apart, so that
// the entry of a server page (boundaries.ts, boundaryEntrySource) holds it and nothing else of router.ts.
import type { ComponentType, ReactNode } from "react";

type BoundaryProps = {
  fallback?: ComponentType<{ error: unknown; reset: () => void }>;
  // changes with each navigation: a page that failed is tried again when
  // somebody goes somewhere, not kept failed for the life of the tab
  resetOn: unknown;
  report?: (error: unknown, info: unknown) => void;
  children?: ReactNode;
};

// `place`: where what is shown in the page's stead is drawn - the page's ErrorBoundary export, or the plain
// notice - for a tree that is not itself in the document: a server page's client components
// (boundary-runtime.js), where it is drawn where the page stood between its layouts. One notice for both: the
// same words, the same markup, the same button.
// `again`: what `reset` does where the page cannot be rendered again in place (a server page: its markup was the
// server's, and it is loaded again).
export function makeRouteBoundary(
  Component: new (props: BoundaryProps) => any,
  createElement: (type: any, props?: any, ...children: any[]) => any,
  place: (shown: any, boundary?: any) => any = (shown) => shown,
  again?: () => void,
): ComponentType<BoundaryProps> {
  return class RouteBoundary extends (Component as any) {
    state: { error: unknown; failed: boolean } = { error: null, failed: false };
    static getDerivedStateFromError(error: unknown) {
      return { error, failed: true };
    }
    componentDidCatch(error: unknown, info: unknown) {
      (this as any).props.report?.(error, info);
    }
    componentDidUpdate(previous: BoundaryProps) {
      if (this.state.failed && previous.resetOn !== (this as any).props.resetOn) {
        (this as any).setState({ error: null, failed: false });
      }
    }
    render() {
      const props = (this as any).props as BoundaryProps;
      if (!this.state.failed) return props.children ?? null;
      const reset = again || (() => (this as any).setState({ error: null, failed: false }));
      if (props.fallback) return place(createElement(props.fallback, { error: this.state.error, reset }), this);
      return place(
        createElement(
          "main",
          { role: "alert", "data-borgo-error": "" },
          createElement("h1", null, "This page stopped working"),
          createElement("p", null, "Something on it failed while it was being shown. What you had typed elsewhere is untouched."),
          createElement("button", { type: "button", onClick: () => location.reload() }, "Reload the page"),
        ),
        this,
      );
    }
  } as unknown as ComponentType<BoundaryProps>;
}
