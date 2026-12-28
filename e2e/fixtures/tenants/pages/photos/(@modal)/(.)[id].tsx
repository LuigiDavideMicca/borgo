import { useTenant, type LoaderContext } from "borgo-framework";

export async function loader({ tenant, params }: LoaderContext<"/photos/[id]">) {
  return { whose: tenant.id, photo: params.id };
}

export default function PhotoOver({ whose, photo }: { whose: string; photo: string }) {
  const { data } = useTenant();
  return (
    <p id="over">
      {data.name} {whose} {photo}
    </p>
  );
}
