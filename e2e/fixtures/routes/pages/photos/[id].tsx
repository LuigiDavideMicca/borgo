import { CsrfField, type ActionContext, type LoaderContext } from "borgo-framework";

export async function loader({ params }: LoaderContext<"/photos/[id]">) {
  return { id: Number(params.id) };
}

export async function action({ params }: ActionContext<"/photos/[id]">) {
  return { liked: Number(params.id) };
}

// the photo's own page: what a full load of its address shows
export default function Photo({ id, actionData }: { id: number; actionData?: { liked: number } }) {
  return (
    <>
      <h1>Photo {id}</h1>
      <p id="full-page">the whole page</p>
      {actionData ? <p id="liked">liked {actionData.liked}</p> : null}
      <form method="post">
        <CsrfField />
        <button id="like">Like</button>
      </form>
    </>
  );
}
