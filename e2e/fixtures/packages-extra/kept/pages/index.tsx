// kept by the page cache, like a page of the app's that says so
export const revalidate = 300;

export const loader = () => ({ at: `${Date.now()}-${Math.random().toString(36).slice(2)}` });

export default function Kept({ at }: { at: string }) {
  return (
    <main>
      <h1 id="kept">Kept</h1>
      <p id="rendered-at">{at}</p>
    </main>
  );
}
