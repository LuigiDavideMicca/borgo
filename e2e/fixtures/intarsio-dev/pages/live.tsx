import { Hello, Late, Read } from "@/lib/kept";

export const hydrate = false;
export const revalidate = "manual";

export const guard = () => {};

export default function LivePage() {
  return (
    <main>
      <h1>live</h1>
      <Hello word="for" />
      <Read />
      <section>
        <Late />
      </section>
      <Hello word="again" />
    </main>
  );
}
