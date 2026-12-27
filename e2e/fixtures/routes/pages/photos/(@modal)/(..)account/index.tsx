import type { LoaderContext } from "borgo-framework";

// /account, one segment up from /photos: behind the guard of pages/account/_layout.tsx here too
export async function loader({ guarded }: LoaderContext) {
  return { who: guarded.user ?? "nobody" };
}

export default function AccountModal({ who }: { who: string }) {
  return (
    <div id="modal" role="dialog">
      <h2>Account of {who} in a modal</h2>
    </div>
  );
}
