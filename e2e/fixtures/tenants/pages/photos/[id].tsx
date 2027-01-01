import { defineCard, useTenant, type CardContext, type LoaderContext } from "borgo-framework";

export const revalidate = 300;

export async function loader({ tenant, params }: LoaderContext<"/photos/[id]">) {
  return { whose: tenant.id, photo: params.id };
}

export const card = defineCard<{ whose: string; photo: string }>({
  render: ({ whose }, { tenant }: CardContext) => <div style={{ display: "flex", width: "100%", height: "100%", background: whose !== tenant.id ? "#000000" : tenant.id === "acme" ? "#aa0011" : "#0011bb" }} />,
  alt: ({ whose }, { tenant }) => `${tenant.data.name}: ${whose}`,
});

export default function Photo({ whose, photo }: { whose: string; photo: string }) {
  const { data } = useTenant();
  return (
    <main>
      <h1 id="photo">
        {data.name} {whose} {photo}
      </h1>
    </main>
  );
}
