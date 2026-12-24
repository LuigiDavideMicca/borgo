import { CsrfField } from "borgo-framework";

// /photos/:id, reached by a navigation from under pages/photos/_layout.tsx:
// shown over the page one is on, with the props of the photo's own page
export default function PhotoModal({ id, actionData }: { id: number; actionData?: { liked: number } | null }) {
  return (
    <div id="modal" role="dialog">
      <h2>Photo {id} in a modal</h2>
      <a id="next" href={`/photos/${id + 1}`}>Next</a> <a id="modal-home" href="/">Home</a>
      {actionData ? <p id="liked">liked {actionData.liked}</p> : null}
      <form method="post">
        <CsrfField />
        <button id="like">Like</button>
      </form>
    </div>
  );
}
