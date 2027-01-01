// how many times the loader and the action of /account ran, in this process
export async function loader() {
  const counts = (globalThis as { __routesCounts?: { loads: number; actions: number } }).__routesCounts ?? { loads: 0, actions: 0 };
  return { loads: counts.loads, actions: counts.actions };
}

export default function Probe({ loads, actions }: { loads: number; actions: number }) {
  return (
    <p id="counts">
      loads {loads} actions {actions}
    </p>
  );
}
