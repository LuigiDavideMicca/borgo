import { useId } from "react";
import { Island } from "borgo-framework";
import { keep } from "borgo-framework/keep";
import { Vote } from "@/components/Vote";

let times = 0;

// what its page hydrates is drawn anew on each page, and the rest of it once
export const Card = keep("card", { revalidate: 3600 }, ({ name }: { name: string }) => {
  const id = useId();
  times++;
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{name} <Vote of={name} from={3} /></h2>
      <p>drawn <output data-testid={`times-${name}`}>{times}</output></p>
      <Island name="IdField" props={{ label: `field of ${name}` }} />
      <Vote of={`${name}-again`} />
      <Island name="Counter" props={{ start: 5 }} />
    </section>
  );
});
