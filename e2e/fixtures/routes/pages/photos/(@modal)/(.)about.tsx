// an interceptor with a loader of its own: asked in the page's place
export async function loader() {
  return { text: "about, in short" };
}

export default function AboutModal({ text }: { text: string }) {
  return (
    <div id="modal" role="dialog">
      <h2>{text}</h2>
    </div>
  );
}
