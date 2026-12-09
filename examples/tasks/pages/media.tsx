import { ApiError, CsrfField, Image, defineForm, field, redirect, useActionPending, type ActionContext, type FormFailure, type LoaderContext } from "borgo-framework";
import type { MediaPhoto } from "@/.borgo/api-types";
import { pageHead } from "@/lib/head";

export const head = pageHead("Media · borgo tasks", "/media");

const upload = defineForm({
  photo: field.file({ types: ["image/png", "image/jpeg", "image/webp", "image/gif"], maxSize: 8 * 1024 * 1024 }),
});

export async function loader({ api }: LoaderContext) {
  return { photos: await api("GET /api/media") };
}

// the photo goes to api/media.go, which stores it in a storage.Store through
// borgo.Uploads; the page then names it as "store:<key>", and /_image draws it
// at the widths images.ts allows
export const actions = {
  upload: async ({ request, api }: ActionContext) => {
    const form = await upload.parse(request);
    if (!form.ok) return form.failure;
    try {
      await api("POST /api/media", { body: { photo: form.data.photo } });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return { errors: { photo: "Sign in to add a photo." }, values: {} };
      if (error instanceof ApiError && error.status === 415) return { errors: { photo: "That file is not a picture." }, values: {} };
      throw error;
    }
    return redirect("/media");
  },
};

export default function Media({ photos, actionData }: { photos: MediaPhoto[]; actionData?: FormFailure<typeof upload.schema> }) {
  const { pending } = useActionPending("upload");
  return (
    <main className="media">
      <h1>Media</h1>
      {/* a picture of images/ named at run time: no import, so /_image draws it */}
      <Image src="images/harbour.jpg" alt="Hills over a harbour at dusk" width={640} height={427} sizes="(min-width: 48rem) 40rem, 100vw" id="runtime-harbour" />
      <form method="post" action="?/upload" encType="multipart/form-data">
        <CsrfField />
        <input type="file" name="photo" accept="image/*" />
        {actionData?.errors?.photo && (
          <p className="error" data-testid="photo-error">
            {actionData.errors.photo}
          </p>
        )}
        <button disabled={pending} data-testid="upload">
          {pending ? "Uploading…" : "Upload"}
        </button>
      </form>
      <ul className="photos" data-testid="photos">
        {photos.map((p) => (
          <li key={p.key}>
            <Image src={`store:${p.key}`} alt={p.name} width={256} height={256} />
          </li>
        ))}
      </ul>
    </main>
  );
}
